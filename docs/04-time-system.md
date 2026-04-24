# 时间系统设计

---

## 三重时间坐标系

```
┌─────────────────────────────────────────────────────────────┐
│  1. Project Beat Time（工程节拍时间）                          │
│     单位：beats（小数）                                        │
│     用途：Clip.startBeat / AutomationPoint.beat / 播放头位置   │
│     特点：全局线性递增，BPM 变化时 beat→sample 映射按 TempoMap  │
├─────────────────────────────────────────────────────────────┤
│  2. Pattern Local Time（Pattern 局部时间）                    │
│     单位：beats（相对 Pattern 起点，0 开始）                    │
│     用途：Note.startBeat / Pattern 内自动化曲线                │
│     特点：独立于 Project，多 Clip 复用同一 Pattern 时互不影响    │
├─────────────────────────────────────────────────────────────┤
│  3. Sample Time（采样时间）                                   │
│     单位：sample frames（整数）                               │
│     用途：RT 线程唯一时间单位，所有音频事件最终都转为此坐标        │
│     特点：由 TempoMap 从 beat 转换，RT 线程不做浮点 BPM 运算    │
└─────────────────────────────────────────────────────────────┘
```

---

## TempoMap

支持多段变速（rit. / accel.），每段恒定 BPM。

```typescript
// packages/shared-types/src/time.ts
interface TempoMap {
  events: TempoEvent[]           // 按 beat 排序，第一个 beat 必须为 0
}

interface TempoEvent {
  beat: number                   // 此段从哪个 beat 开始
  bpm: number
  // 派生字段（precomputed，不序列化，启动时重建）
  _sampleOffset: number          // 对应 sample 绝对位置（依赖 sampleRate）
}
```

**Beat → Sample 转换：**
```typescript
function beatToSample(beat: number, map: TempoMap, sampleRate: number): number {
  // 找到 beat 所在的 TempoEvent 段
  let seg = map.events[0]
  for (const e of map.events) {
    if (e.beat > beat) break
    seg = e
  }
  const beatsIntoSeg = beat - seg.beat
  const samplesPerBeat = (60 / seg.bpm) * sampleRate
  return seg._sampleOffset + beatsIntoSeg * samplesPerBeat
}
```

**RT 线程只使用预计算的 `_sampleOffset`**，不在 RT 线程内运行上述函数。Scheduler Thread 每次 BPM 变更后重建 TempoMap 并通过 lock-free channel 推送给 RT 线程。

---

## 时间坐标映射链

```
Livecoding cycle string ("bd sd bd sd")
    │
    ▼  Parser → 解析为 cycle-relative 事件（0.0～1.0 小数位置）
CycleEvent { onset: 0.0, note: 36 }
CycleEvent { onset: 0.5, note: 38 }
    │
    ▼  CycleScheduler 将 cycle 映射到 Pattern Local Time
    │  一个 cycle = beatsPerCycle × (60/BPM) 拍
    │  onset_beat = cycleStart_beat + onset × beatsPerCycle
Pattern Local Beat Time { beat: 0.0, note: 36 }
Pattern Local Beat Time { beat: 2.0, note: 38 }
    │
    ▼  Clip 实例化（Clip.startBeat + loopOffset）
Project Beat Time { beat: 8.0, note: 36 }
Project Beat Time { beat: 10.0, note: 38 }
    │
    ▼  TempoMap.beatToSample()
Sample Time { sample: 172032, note: 36 }
Sample Time { sample: 215040, note: 38 }
    │
    ▼  Scheduler Thread 推送到 RT 事件队列
ASIO RT Thread 在精确 sample 位置触发音符
```

---

## Clip 与 Loop 的时间处理

```
Clip.startBeat = 4.0
Clip.durationBeats = 8.0
Pattern.durationBeats = 2.0
Clip.loop.enabled = true

时间轴上的展开：
beat: 0  1  2  3  4  5  6  7  8  9  10  11  12
                   [Clip start]
                   [Pattern 0-2][Pattern 0-2][Pattern 0-2][Pattern 0-2]
                                                           [Clip end = 12.0]

计算当前 Project beat 对应 Pattern Local beat：
localBeat = (projectBeat - clip.startBeat - loopOffset) % pattern.durationBeats
```

---

## Livecoding 与时间系统的特殊处理

### CycleScheduler

Strudel/TidalCycles 使用"cycle"而非"beat"作为单位。需要维护 cycle 与 beat 的映射：

```typescript
// packages/livecoding/src/runtime/cycle-scheduler.ts
class CycleScheduler {
  private cycleStartBeat = 0
  private beatsPerCycle = 4       // 默认 4 拍一个 cycle

  // 在 Scheduler Thread 的每次 tick 中调用
  tick(currentBeat: number, lookaheadBeats: number): ScheduledEvent[] {
    const events: ScheduledEvent[] = []
    const cycleStart = Math.floor(currentBeat / this.beatsPerCycle)
    const cycleEnd   = Math.ceil((currentBeat + lookaheadBeats) / this.beatsPerCycle)

    for (let c = cycleStart; c <= cycleEnd; c++) {
      const cycleBeginBeat = c * this.beatsPerCycle
      const arcEvents = this.runtime.queryArc(c, c + 1)  // Strudel 用 Arc[0,1]

      for (const e of arcEvents) {
        const projectBeat = cycleBeginBeat + e.onset * this.beatsPerCycle
        if (projectBeat >= currentBeat && projectBeat < currentBeat + lookaheadBeats) {
          events.push({ projectBeat, ...e })
        }
      }
    }
    return events
  }
}
```

### Automation 时间处理

自动化曲线存储在 Project Beat Time 坐标中。RT 线程查询方式：

```rust
// Scheduler Thread（非 RT）预计算下一 buffer 的参数值
fn compute_param_values(
    lane: &AutomationLane,
    from_beat: f64,
    to_beat: f64,
    sample_rate: u32,
) -> Vec<(u64, f32)>  // (sample_offset, value)
```

**不在 RT 线程内插值贝塞尔曲线**——所有插值在 Scheduler Thread 完成后以 sample-accurate 事件形式传递给 RT 线程。

---

## 时间系统边界总结

| 坐标 | 谁读写 | 精度 |
|------|--------|------|
| Project Beat | UI / Scheduler | f64（足够精确到 1/1000 拍） |
| Pattern Local Beat | UI / LiveAST Bridge | f64 |
| Sample Time | Scheduler（写）/ RT Thread（读） | u64 integer |
| Cycle（Strudel） | CycleScheduler 内部 | f64 Arc |
