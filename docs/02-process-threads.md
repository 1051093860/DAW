# 进程 · 线程 · IPC 模型

## 总体结构

```
┌──────────────────────────────────────────────────────────────┐
│  Electron Renderer Process（Chromium）                        │
│  React / PixiJS / Monaco / Zustand                           │
│  运行在独立的 Chromium 渲染进程中                               │
┌─────────────────────────┬────────────────────────────────────┘
                          │ contextBridge (preload.ts)
                          │ 文件 IO / 菜单经 IPC，音频桥接直连 preload
┌─────────────────────────▼────────────────────────────────────┐
│  Electron Main Process（Node.js）                             │
│                                                              │
│  主进程只负责窗口、菜单、dialog、生命周期管理                  │
└─────────────────────────┬────────────────────────────────────┘
                          │ preload 直接 require `.node`
┌─────────────────────────▼────────────────────────────────────┐
│  Electron Preload Context（每个窗口一个桥接上下文）            │
│                                                              │
│  ┌─────────────────────────────────────────────────────┐    │
│  │  audio-engine.node  （napi-rs native addon）         │    │
│  │                                                     │    │
│  │  ┌──────────────┐  ┌──────────────┐  ┌──────────┐  │    │
│  │  │ JS 调用线程   │  │ Scheduler    │  │ WASAPI RT │  │    │
│  │  │ (preload)     │  │ Thread       │  │ Thread    │  │    │
│  │  │ 接受 bridge 调用│ │ beat 调度    │  │ <1ms 预算 │  │    │
│  │  └──────┬───────┘  └──────┬───────┘  └────┬─────┘  │    │
│  │         │                 │               │        │    │
│  │         │    Rust MPSC channels           │        │    │
│  │         └─────────────────┴───────────────┘        │    │
│  └─────────────────────────────────────────────────────┘    │
└──────────────────────────────────────────────────────────────┘
```

---

## napi-rs 桥接设计

### 为什么选 napi-rs 而不是子进程 / gRPC

| 方案 | 优点 | 缺点 |
|------|------|------|
| napi-rs（`.node` addon） | 零序列化，直接共享内存；延迟极低 | 引擎崩溃会拖垮整个 Electron 进程 |
| 子进程 + stdio JSON | 隔离性好 | 参数更新延迟高（序列化开销） |
| gRPC / WebSocket | 未来跨机器扩展 | 对 ASIO 实时参数更新来说延迟不可接受 |

结论：MVP 阶段用 napi-rs，音频引擎 panic 时当前窗口进程会受影响但可接受；后期 MVP3 可迁移到独立宿主进程。

### napi-rs 暴露的接口类型

```typescript
// packages/engine-api/src/types.ts（由 napi-rs #[napi] 自动生成）

class AudioEngine {
  // 初始化，选择 ASIO 设备
  static create(config: EngineConfig): AudioEngine

  // Transport
  play(): void
  stop(): void
  seek(beatPosition: number): void
  setBpm(bpm: number): void

  // 参数（实时安全：写入 AtomicF32 slot，不阻塞 RT 线程）
  setParameter(deviceId: string, paramId: string, value: number): void
  getParameter(deviceId: string, paramId: string): number

  // 播放头查询（从 AtomicU64 读取，无锁）
  getPlayheadBeat(): number

  // 工程数据推送（非实时，触发 Scheduler 重建）
  loadProjectSnapshot(snapshot: Uint8Array): void  // MessagePack 序列化的 Project

  // 事件回调（Scheduler → UI，节流到 60fps）
  onPlayheadUpdate(cb: (beat: number) => void): void
  onMidiOutput(cb: (msg: MidiMessage) => void): void
}
```

### IPC 调用流程

**UI → Engine（用户操作）：**
```
用户点击 Play 按钮
  → React dispatch → Zustand transport-store.play()
  → useAudioEngine() 调用 preload bridge 的 engine.play()
  → Rust 端：设置 AtomicBool is_playing = true
  → 下一个 WASAPI buffer 回调中 RT 线程读取此 flag 开始调度
```

**Engine → UI（状态回报）：**
```
ASIO RT Thread 每 buffer 更新 AtomicU64 playhead_sample
  → Scheduler Thread（非 RT）每 16ms 轮询此值
  → 换算为 beat position
  → preload 暴露 getPlayheadSample()
  → renderer 的 requestAnimationFrame 轮询换算 beat，更新 Zustand transport-store
  → PixiJS PlayheadLayer 下一帧更新位置
```

---

## 当前实现说明（2026-04）

- 文件保存/加载、菜单命令仍经 `ipcRenderer.invoke` / `ipcMain.handle`。
- 音频桥接不再经过 `audio:*` IPC channel，避免主进程初始化时序影响播放链路。
- 业务状态不进入 main；main 只是 shell，不是“Node 后端”。

---

## 三个关键线程详解

### 1. JS 主线程 / Renderer Process

- 运行 React、PixiJS、Monaco、Zustand
- 禁止在此线程做超过 16ms 的同步计算
- 所有繁重计算（LiveIR 编译、大型 Pattern diff）放入 Web Worker

### 2. Scheduler Thread（Rust，非 RT）

职责：提前 N 个 buffer 预计算即将触发的事件，生成**事件队列**推送给 RT Thread。

```rust
// 伪代码
loop {
    let lookahead_samples = buffer_size * 4;  // 提前 4 个 buffer
    let events = scheduler.compute_events(
        playhead_sample,
        playhead_sample + lookahead_samples,
        &project_snapshot,
    );
    // 写入 lock-free SPSC 队列
    event_queue_tx.push_bulk(events);
    thread::sleep(Duration::from_millis(2));  // 每 2ms 刷新一次
}
```

### 3. ASIO RT Thread（Rust，硬实时）

```rust
// ASIO 回调，必须在 deadline 内完成（通常 < 1ms）
fn audio_callback(output: &mut [f32], frames: usize) {
    // 1. 从 SPSC 队列取出当前 buffer 范围内的事件（零分配）
    while let Some(event) = event_queue_rx.pop() {
        graph.trigger_event(event);
    }
    // 2. 渲染 AudioGraph（纯计算，无锁，无 IO）
    graph.process(output, frames);
    // 3. 更新 playhead atomic（单写多读，无锁）
    playhead.fetch_add(frames as u64, Ordering::Release);
}
```

**RT 线程禁止清单（必须运行时检测）：**
- `Box::new` / `Vec::push` / 任何 heap 分配
- `Mutex::lock` / `RwLock::write`
- `println!` / `log::info!`（调试期用 `assert_no_alloc` crate 检测）
- 任何系统调用（文件、网络、sleep）

---

## ASIO 支持

Windows ASIO 要求音频线程以最高实时优先级运行，CPAL 的 Windows 后端原生支持 ASIO（需要 ASIO SDK）。

```toml
# native/audio-engine/Cargo.toml
[features]
asio = ["cpal/asio"]

[dependencies]
cpal = { version = "0.15", features = ["asio"] }
```

**ASIO 设备枚举（在 Main Process 执行，非 RT）：**
```typescript
// engine-api 暴露
getAsioDevices(): AsioDevice[]
// 示例返回：[{ id: "ASIO4ALL v2", latencyFrames: 64 }, ...]
```

**延迟补偿：** 当 ASIO buffer size 为 64 frames @ 48kHz，延迟约 1.3ms。Scheduler 的 lookahead 必须 > 2× buffer size 以保证 sample-accurate 触发。

---

## 参数更新的双缓冲方案

防止 UI 修改参数时与 RT 线程产生竞争：

```
                 UI Thread
                     │
           写入 pending_params[slot_A]
                     │
                     ▼
         atomic_swap(active_slot, A↔B)
                     │
                     ▼
    RT Thread 在下一个 buffer 开始时读取 active_slot
    使用 params[active_slot] 渲染整个 buffer
    （B slot 此时对 UI 安全可写）
```

单精度浮点参数由 `AtomicF32`（实际实现为 `AtomicU32` + bit cast）存储，无需双缓冲，直接原子写即可。复杂参数（如插件 preset blob）才需要双缓冲。
