# 风险与已知难点

---

## 1. 实时音频线程（最高优先级风险）

### 内存分配（致命）

RT 线程中的任何 `alloc`/`dealloc` 都可能触发系统互斥锁，导致 glitch。

**检测方式：** 在 Debug 构建中用 `assert_no_alloc` crate 包裹回调：
```rust
#[cfg(debug_assertions)]
fn audio_callback(output: &mut [f32]) {
    assert_no_alloc(|| {
        // 一旦发生分配，程序 panic，立刻暴露问题
        process_audio(output);
    });
}
```

### 优先级反转（难以调试）

如果 Scheduler Thread 持有一个 Mutex，而 RT Thread 也需要它，RT 线程会被阻塞。

**解决方案：** 所有跨线程通信使用 `rtrb`（lock-free SPSC）或 `crossbeam::channel`（MPSC）。RT 线程 **永远不持锁**。

### ASIO 回调超时

ASIO buffer size 64 frames @ 48kHz = 1.3ms 预算。如果回调超时，驱动会报 xrun。

**监控：** 每个 buffer 记录起始和结束时间，若超过 80% 预算则记录警告（写入非 RT 侧的 ring buffer，延迟上报到 UI）。

---

## 2. PixiJS 大型时间线性能

### draw call 数量

PixiJS 每个 `Graphics` 对象是独立的渲染批次。1000 个 Clip = 1000 draw calls，帧率下降明显。

**解决：** 使用 PixiJS v8 的 `BatchRenderer` 或将同颜色 Clip 合并为一个 `Graphics` 对象（按颜色分组批次绘制）。

### 全量重建 vs 增量更新

每次 store 变更不应重建所有 Sprite，只更新变化的属性（x / width / color）。

**模式：** 为每个 ClipId 维护一个 `ClipSprite` 对象，store selector 的 `subscribe` 回调只修改对应 sprite 的最小属性集。

### 文字渲染

PixiJS 的 `Text` 对象在每次内容变更时会重新生成纹理（昂贵）。Clip 名称等静态文字应用 `BitmapText`（预烘焙字形纹理），动态文字（如播放时间）用 `Text` 但严格节流更新。

---

## 3. LiveAST 双向同步的边缘情况

### 注释丢失

用户在 DSL 代码中写了注释，Piano Roll 编辑后重建 AST 生成的代码不含注释。

**方案：** AST 节点保留 `trailingComment` / `leadingComment` 字段，序列化时附加还原。

### 非整数步长

用户在 Piano Roll 把 note 放在不对齐 step grid 的位置（如 swing groove），`noteSequenceToAST` 无法精确还原。

**方案：** 当检测到此情况时，自动将 `sourceOfTruth` 降级为 `code-primary`，并弹出提示："此操作超出结构化同步范围，代码视图已切换为只读"。

### 多个 statement 修改串联

用户同时选中多个 Piano Roll 中不同 LiveBlock 的 note 并整体移调，需要同时更新多个 AST statement。

**方案：** batch 更新，在一次 `executeEdits` 调用中提交所有变更，确保 Monaco undo 历史为一条记录。

---

## 4. Electron + napi-rs 打包

### 平台差异

napi-rs 编译出的 `.node` 文件是平台原生二进制，需要针对每个 Electron 版本的 Node.js ABI 编译。

**方案：**
```json
// package.json
"scripts": {
  "build:native": "cargo-cp-artifact -nc native/audio-engine/audio_engine.node -- cargo build --release",
  "electron:rebuild": "electron-rebuild -f -w audio-engine"
}
```

使用 `@napi-rs/cli` 的 `napi build --platform` 针对 win32-x64-msvc 编译。

### Electron 版本锁定

napi-rs 绑定的 Node.js ABI 版本与 Electron 内置的 Node 版本必须一致，不能随意升级 Electron。建议主 `package.json` 中锁定 Electron 精确版本。

---

## 5. Undo/Redo 设计

### 快照方案的问题（不推荐）

每次操作保存整个 Project 快照。30s 工程文件可能有 5MB，100 步 undo = 500MB 内存。

### 推荐：Operation + Inverse

```typescript
interface HistoryEntry {
  description: string         // 用于 UI 显示："Move Clip"
  do: ProjectOperation        // 正向操作（Immer producer）
  undo: ProjectOperation      // 逆向操作（do 执行前自动计算）
}

type ProjectOperation = (draft: Draft<Project>) => void
```

**生成 inverse 的方法：** 在执行 do 之前，记录被修改实体的当前值，生成"恢复到该值"的 inverse operation。

### 合并操作

连续拖拽 Clip 位置会产生大量 HistoryEntry。使用 `mergeThreshold` 将同一拖拽手势的所有移动合并为一条：

```typescript
function shouldMerge(last: HistoryEntry, current: HistoryEntry): boolean {
  return last.type === current.type &&
         last.targetId === current.targetId &&
         Date.now() - last.timestamp < 500  // 500ms 内同类操作合并
}
```

---

## 6. 工程文件版本迁移

### 版本号规范

```typescript
// 工程文件 JSON 顶层
{ "schemaVersion": 3, "project": { ... } }
```

每次破坏性数据结构变更时，`schemaVersion + 1`，并添加迁移函数：

```typescript
// packages/project-model/src/serialization/migrations.ts
const migrations: Record<number, (prev: unknown) => unknown> = {
  1: (v0) => { /* 0→1: Track 增加 isArmed 字段 */ },
  2: (v1) => { /* 1→2: AutomationPoint 增加 bezierControl */ },
  3: (v2) => { /* 2→3: CodeFragment 增加 language 字段 */ },
}

function migrateProject(raw: unknown, currentVersion: number): Project {
  let data = raw as any
  const fromVersion = data.schemaVersion ?? 0
  for (let v = fromVersion; v < currentVersion; v++) {
    data = migrations[v + 1](data)
    data.schemaVersion = v + 1
  }
  return data as Project
}
```

### 向前兼容

新版本总是能读取旧版本工程文件（通过迁移）。旧版本无法读取新版本文件（提示"请升级版本"）。

---

## 7. Windows 特有问题

### HWND / 插件 UI（MVP3 才面对）

VST3 插件的 UI 需要一个原生 HWND 父窗口。Electron 的 BrowserWindow 可以通过 `nativeWindowHandle()` 获取 HWND，但将插件 HWND 嵌入 Chromium 的 composited layer 会导致 z-order 问题（插件 UI 可能挡住所有 Web 内容）。

**MVP3 推荐方案：** 放弃嵌入，所有插件 UI 开独立的 `BrowserWindow`（`nativeWindowOptions: { parent: mainWindow }`），模拟浮动调色板。

### DPI 缩放混用

如果系统 DPI 为 150%，Electron WebView 按 150% 渲染，PixiJS resolution 也设为 1.5。但 napi-rs 回调中传来的参数坐标是逻辑像素，需统一换算基准。

**原则：** UI 层所有坐标均为逻辑像素（CSS px），PixiJS `autoDensity: true` 自动处理物理像素。引擎层（Rust）不感知 DPI，只处理音频 sample。
