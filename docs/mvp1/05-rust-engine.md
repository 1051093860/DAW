# MVP1 · Rust 音频引擎

## Cargo.toml

```toml
# native/audio-engine/Cargo.toml
[package]
name = "audio-engine"
version = "0.1.0"
edition = "2021"

[lib]
crate-type = ["cdylib"]   # napi-rs 需要 cdylib

[dependencies]
napi        = { version = "2", features = ["napi6", "async"] }
napi-derive = "2"
cpal        = { version = "0.15" }           # MVP1 先用 WASAPI
crossbeam   = "0.8"
atomic_float = "1"

[features]
asio = ["cpal/asio"]   # 留 flag，MVP1 不启用

[build-dependencies]
napi-build = "2"
```

---

## 核心结构

```rust
// src/lib.rs
use napi_derive::napi;
use std::sync::{Arc, atomic::{AtomicBool, AtomicU64, Ordering}};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};

#[napi]
pub struct AudioEngine {
  stream:       cpal::Stream,
  is_playing:   Arc<AtomicBool>,
  playhead_sample: Arc<AtomicU64>,
  sample_rate:  u32,
  // 参数槽：indexed by (device_slot, param_slot)
  param_slots:  Arc<Vec<atomic_float::AtomicF32>>,
  // 调度队列（非 RT→RT）
  event_tx:     crossbeam::channel::Sender<ScheduledEvent>,
}
```

---

## 初始化与 WASAPI 流

```rust
#[napi]
impl AudioEngine {
  #[napi(factory)]
  pub fn create() -> napi::Result<Self> {
    let host   = cpal::default_host();
    let device = host.default_output_device()
        .ok_or_else(|| napi::Error::from_reason("No output device"))?;
    let config = device.default_output_config()
        .map_err(|e| napi::Error::from_reason(e.to_string()))?;
    let sample_rate = config.sample_rate().0;

    let is_playing      = Arc::new(AtomicBool::new(false));
    let playhead_sample = Arc::new(AtomicU64::new(0));
    let param_slots     = Arc::new((0..256).map(|_| atomic_float::AtomicF32::new(0.0)).collect());

    let (event_tx, event_rx) = crossbeam::channel::bounded::<ScheduledEvent>(4096);

    // 简单合成器状态（RT 端拥有）
    let synth = SimpleSynth::new(sample_rate);

    let is_playing_rt  = Arc::clone(&is_playing);
    let playhead_rt    = Arc::clone(&playhead_sample);
    let params_rt      = Arc::clone(&param_slots);

    let stream = device.build_output_stream(
      &config.into(),
      move |data: &mut [f32], _| {
        render_audio(data, &is_playing_rt, &playhead_rt, &params_rt, &event_rx, &synth);
      },
      |e| eprintln!("Audio error: {e}"),
      None,
    ).map_err(|e| napi::Error::from_reason(e.to_string()))?;

    stream.play().map_err(|e| napi::Error::from_reason(e.to_string()))?;

    Ok(Self { stream, is_playing, playhead_sample, sample_rate, param_slots, event_tx })
  }
}
```

---

## RT 渲染函数（禁止分配/阻塞）

```rust
fn render_audio(
  output: &mut [f32],
  is_playing: &AtomicBool,
  playhead: &AtomicU64,
  params: &[atomic_float::AtomicF32],
  events: &crossbeam::channel::Receiver<ScheduledEvent>,
  synth: &SimpleSynth,
) {
  let frames = output.len() / 2;  // stereo

  if !is_playing.load(Ordering::Relaxed) {
    output.fill(0.0);
    return;
  }

  let current_sample = playhead.load(Ordering::Relaxed);

  // 取出当前 buffer 范围内的事件（try_recv，非阻塞）
  while let Ok(event) = events.try_recv() {
    if event.sample_pos >= current_sample + frames as u64 { break }
    synth.handle_event(&event);
  }

  // 渲染合成器
  synth.render(output, frames);

  // 更新 playhead
  playhead.fetch_add(frames as u64, Ordering::Release);
}
```

---

## 内置简单合成器（Sine / Saw / Square）

```rust
pub struct SimpleSynth {
  voices: [Voice; 16],    // 16 音同时发音
  sample_rate: f32,
}

struct Voice {
  pitch: u8, vel: f32,
  phase: f32, active: bool,
  wave: WaveType,
}

impl SimpleSynth {
  pub fn render(&mut self, output: &mut [f32], frames: usize) {
    for (i, frame) in output.chunks_mut(2).enumerate() {
      let mut sample = 0f32;
      for v in &mut self.voices {
        if !v.active { continue }
        let freq = midi_to_freq(v.pitch);
        sample += match v.wave {
          WaveType::Sine  => (v.phase * std::f32::consts::TAU).sin(),
          WaveType::Saw   => 2.0 * v.phase - 1.0,
          WaveType::Square=> if v.phase < 0.5 { 1.0 } else { -1.0 },
        } * v.vel * 0.3;
        v.phase = (v.phase + freq / self.sample_rate).fract();
      }
      frame[0] = sample; frame[1] = sample;
    }
  }
}

fn midi_to_freq(pitch: u8) -> f32 {
  440.0 * 2f32.powf((pitch as f32 - 69.0) / 12.0)
}
```

---

## napi-rs 暴露的接口

```rust
#[napi]
impl AudioEngine {
  #[napi] pub fn play(&self)  { self.is_playing.store(true,  Ordering::Relaxed); }
  #[napi] pub fn stop(&self)  { self.is_playing.store(false, Ordering::Relaxed);
                                 self.playhead_sample.store(0, Ordering::Relaxed); }
  #[napi] pub fn get_playhead_sample(&self) -> u32 {
    self.playhead_sample.load(Ordering::Relaxed) as u32
  }
  #[napi] pub fn set_parameter(&self, slot: u32, value: f64) {
    if let Some(p) = self.param_slots.get(slot as usize) {
      p.store(value as f32, Ordering::Relaxed);
    }
  }
  #[napi] pub fn schedule_note(&self, sample_pos: u64, pitch: u32, vel: u32, note_on: bool) {
    let _ = self.event_tx.try_send(ScheduledEvent { sample_pos, pitch: pitch as u8,
                                                     vel: vel as u8, note_on });
  }
}
```

---

## Scheduler（JS 侧，非 RT）

每 16ms 轮询，提前 2 个 buffer 预提交事件：

```typescript
// packages/engine-api/src/scheduler.ts
export class PatternScheduler {
  private intervalId?: ReturnType<typeof setInterval>
  private sampleRate = 48000
  private LOOKAHEAD_SAMPLES = 48000 * 0.05  // 50ms lookahead

  start(engine: AudioEngine, getProject: () => Project, getBpm: () => number) {
    this.intervalId = setInterval(() => {
      const currentSample = engine.getPlayheadSample()
      const endSample     = currentSample + this.LOOKAHEAD_SAMPLES
      const bpm           = getBpm()
      const project       = getProject()

      for (const track of project.tracks) {
        for (const clip of track.clips) {
          const pattern = project.patterns.find(p => p.id === clip.patternId)!
          for (const note of pattern.notes) {
            const absStartBeat = clip.startBeat + note.startBeat
            const startSample  = beatToSample(absStartBeat, bpm, this.sampleRate)
            const endNoteSample = beatToSample(absStartBeat + note.durationBeats, bpm, this.sampleRate)

            if (startSample >= currentSample && startSample < endSample) {
              engine.scheduleNote(BigInt(startSample),   note.pitch, note.velocity, true)
              engine.scheduleNote(BigInt(endNoteSample), note.pitch, 0,             false)
            }
          }
        }
      }
    }, 16)
  }

  stop() { clearInterval(this.intervalId) }
}

function beatToSample(beat: number, bpm: number, sampleRate: number): number {
  return Math.floor(beat * (60 / bpm) * sampleRate)
}
```

当前实现中，这个 JS Scheduler 运行在 renderer，通过 `window.electron.AudioEngine` 调用 preload 内缓存的 native engine 实例；不再经过 Electron main 进程转发。

---

## 播放头回传到 UI

```typescript
// 60fps 轮询（requestAnimationFrame，不阻塞 RT 线程）
function startPlayheadSync(engine: AudioEngine, bpm: number, sampleRate: number) {
  function frame() {
    if (useTransportStore.getState().isPlaying) {
      const sample = engine.getPlayheadSample()
      const beat   = sample / (60 / bpm * sampleRate)
      useTransportStore.getState().setPlayhead(beat)
    }
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
}
```

## 当前桥接边界（2026-04）

- `audio-engine.node` 由 `apps/desktop/electron/preload.ts` 懒加载。
- renderer 不直接 `require()` native addon，只通过 `contextBridge` 获取最小音频接口。
- Electron main 不持有音频实例，因此播放初始化不再依赖 `audio:*` IPC handler 注册时序。
