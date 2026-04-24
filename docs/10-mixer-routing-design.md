# Unified Slot / Node / Scheduler Design

## 设计目标

这次不沿用“先有 mixer，再把 source 接进去”的旧思路，直接改成统一的信号系统：

- Node/JS 侧负责控制平面
- Rust 侧负责执行平面
- 所有可被调度、预处理、路由、混音、发送到外设的东西，都先统一成 `slot signal`
- 所有执行单元都统一成 `node`
- 所有连接都统一成 `typed edge`
- 不支持环路，只支持 DAG

你提出的新核心点是对的：

- Node/JS 侧要有一个专门管理 slot 信号输出的构建器
- Node/JS 侧要有 scheduler，根据 fragment / arrangement / transport 状态推进时间并产生 slot 信号
- Strudel 不是“再塞进 note scheduler”，而是一个独立的 slot 来源
- Piano Roll、曲线、点击键盘、预览模式、scrub 模式，本质上都应该被统一成 slot signal source

这份文档按这个模型重新设计。

---

## 总体分层

### Layer A: Project Model

定义：

- arrangement / fragment / piano roll / curve / strudel block
- slot 定义
- node 定义
- edge 定义
- device 定义
- transport state

这一层是持久化真相，不直接执行音频。

### Layer B: Node/JS Control Plane

这一层是新架构的核心，负责三件事：

1. `SlotSignalBuilder`
   - 根据当前 UI 操作、预览状态、transport 状态生成 slot 信号源配置
2. `Scheduler`
   - 推进时间
   - 读取 arrangement / fragment / curve / strudel 状态
   - 生成未来窗口内的事件和控制值
3. `GraphCompiler`
   - 把项目中的 node/slot/edge 编译成 Rust 可执行计划

### Layer C: Rust Execution Plane

Rust 侧不负责“理解编排器语义”，只负责：

- 接收编译后的 graph plan
- 接收 scheduler 推送的事件/控制数据
- 渲染音频
- 发送 MIDI / Audio 到外设
- 提供 meter / transport / runtime state 回读

---

## 核心原则

### 1. Slot 是统一信号边界，不是仅音频概念

`slot` 不是“某个 mixer 通道的口”，而是整个系统里统一的信号发射/接收端口。

slot 可以承载：

- note / gate / pitch bend / CC / automation value
- audio block
- MIDI packet

### 2. Scheduler 只生成时间相关信号，不直接做 DSP

Node/JS scheduler 负责：

- 生成 note on/off
- 生成曲线当前值
- 生成 transport/scrub 相关的触发
- 触发预览播放

但它不负责：

- 混音
- plugin DSP
- buffer mixing
- latency compensation 的实际样本级执行

### 3. Strudel 是独立 source，不塞进 piano-roll 语义

Strudel slot 不应该伪装成 piano roll。

它是：

- 一个独立的 source node
- 直接输出已经处理好的 audio block
- 将来 StrudelJS 移植到 Rust 后，这个 node 的实现位置可以从 JS 迁到 Rust，但 slot 语义不变

### 4. 不支持环路

graph 必须保持 DAG：

- node graph DAG
- audio routing DAG
- control routing DAG

发现环路时，project-model 层直接报错，不让进入编译。

---

## 概念模型

## 1. Slot

Slot 是系统中的统一端口。

```typescript
type SlotId = string

interface Slot {
  id: SlotId
  name: string
  ownerNodeId: NodeId
  direction: 'input' | 'output'
  signalType: SlotSignalType
  channelLayout?: ChannelLayout
}

type SlotSignalType =
  | 'note-stream'
  | 'curve-value'
  | 'audio-stream'
  | 'midi-stream'
  | 'transport-sync'
  | 'trigger-stream'

type ChannelLayout = 'mono' | 'stereo'
```

### 为什么 `curve-value` 和 `note-stream` 也是 slot

因为你已经明确了：

- 钢琴卷帘窗输出 note 等控制流
- 曲线输出当前 scheduler 扫到的值
- 预览和手动触发也要走统一输出

如果这些不用 slot 表达，后面就会出现两套图：

- 音频图
- 控制图

更好的设计是：

- 统一 slot
- 统一 edge
- 用类型约束区分不同信号

---

## 2. Node

Node 是可执行或可路由的单元。

```typescript
type NodeId = string

interface BaseNode {
  id: NodeId
  name: string
  kind: NodeKind
  inputs: SlotId[]
  outputs: SlotId[]
}

type NodeKind =
  | 'arrangement-source'
  | 'fragment-source'
  | 'preview-source'
  | 'piano-roll-source'
  | 'curve-source'
  | 'strudel-source'
  | 'instrument-device'
  | 'effect-device'
  | 'mixer-device'
  | 'audio-output-device'
  | 'midi-output-device'
  | 'audio-input-device'
  | 'midi-input-device'
```

建议整体上分 4 类：

- `SourceNode`: 产生信号
- `DeviceNode`: 消费或变换信号
- `MixerNode`: 汇总与分发音频
- `IO Node`: 与外设交互

---

## 3. Edge

所有连接都是 typed edge。

```typescript
type EdgeId = string

interface Edge {
  id: EdgeId
  fromSlotId: SlotId
  toSlotId: SlotId
  signalType: SlotSignalType
  gainDb?: number
  isEnabled: boolean
}
```

规则：

- `signalType` 必须兼容
- `audio-stream` 才允许 `gainDb`
- `curve-value` / `note-stream` 不允许连接到 `audio-stream input`
- `midi-stream` 不允许连接到 `audio output`

---

## Node/JS 侧核心子系统

## 1. Slot Signal Builder

这是“管理 Node/JS 侧 slot 信号输出的构建”。

它不是 scheduler 本身，而是把所有播放模式统一映射成 slot source 状态。

它需要统一管理这些来源：

- arrangement 播放
- fragment/clip 预览播放
- piano roll 单独试听
- timeline scrub / 手动拖动时间轴
- 点击钢琴键盘
- 键盘按键触发
- strudel 引擎输出
- 曲线扫描值

建议接口：

```typescript
interface SlotSignalBuilder {
  buildSources(state: RuntimeControlState): BuiltSlotSources
}

interface BuiltSlotSources {
  sources: RuntimeSourceBinding[]
}

---

## Runtime Status Update (2026-04-08)

Current native Rust execution plane status in this repository:

- `apply_runtime_graph` is live.
- `apply_runtime_graph_patch` is live.
- `update_mixer_node` is live.
- `configure_effect_vst3` is live.
- `apply_scheduler_batch` is live.

Scheduler batch currently supports three input families:

- absolute-time note events
- curve/control value writes
- slot audio writes

Block-internal sample-offset execution status:

- note events: implemented
- mixer `volume_db` / `pan` curve writes: implemented
- VST3 parameter writes through `inputParameterChanges`: implemented
- slot audio writes: implemented

Currently supported curve/control targets:

- `mixer-volume-db`
- `mixer-pan`
- `vst3-param:<id>`
- `vst3-parameter:<id>`

Source/runtime notes:

- Strudel is still a placeholder source node, but its audio output slot can receive `slotAudioWrites`.
- VST3 parameter automation is connected to the real VST3 `inputParameterChanges` path, not a fake controller-only path.
- Runtime graph execution is still DAG-only. Feedback routing is not supported.
- Step changes are supported at a sample offset. Ramps and automation interpolation are not implemented yet.
- Mixer curve writes now also support optional linear ramps through `rampDurationSamples`.
- VST3 parameter writes now accept `rampDurationSamples` too. The host expands them into multiple sample-accurate parameter points inside the block.

Smoke coverage currently includes:

- runtime graph apply
- runtime graph patch
- scheduler batch note timing
- sample-offset note timing
- sample-offset mixer curve timing
- sample-offset slot audio timing
- mixed batch timing
- real VST3 parameter automation

interface RuntimeSourceBinding {
  slotId: SlotId
  sourceKind:
    | 'arrangement'
    | 'fragment-preview'
    | 'piano-preview'
    | 'scrub-preview'
    | 'keyboard-preview'
    | 'strudel-audio'
    | 'curve-follow'
}
```

### 关键点

不要让 UI 各自直接调用 Rust：

- 不要 Piano Roll 自己直接发 note
- 不要 Arrangement 自己直接 schedule note
- 不要 Strudel 面板自己直接找 engine

都应该先写进 `RuntimeControlState`，再由 `SlotSignalBuilder` 统一产出“当前有哪些 slot source 在活跃”。

---

## 2. Scheduler

Scheduler 是 Node/JS 控制平面的时间驱动器。

### 职责

- 根据 transport 状态推进时间
- 根据 arrangement / fragment / preview 模式决定哪些 source 活跃
- 根据 lookahead 窗口扫描 note / curve / trigger
- 生成未来窗口内的事件和控制值

### 不负责

- plugin DSP
- mixing
- audio device IO
- sample-accurate graph rendering

### 推荐接口

```typescript
interface Scheduler {
  tick(nowSample: number, lookaheadSamples: number): SchedulerBatch
}

interface SchedulerBatch {
  noteEvents: NoteEvent[]
  curveValues: CurveValuePoint[]
  triggerEvents: TriggerEvent[]
  slotAudioWrites: SlotAudioWrite[]
}
```

其中：

- `noteEvents` 给 instrument/control slots
- `curveValues` 给 curve slots
- `slotAudioWrites` 专门给 Strudel audio slot 这种“已经有音频块”的来源

### Transport 模式建议

```typescript
type TransportMode =
  | 'stopped'
  | 'playing-arrangement'
  | 'playing-preview'
  | 'scrubbing'
  | 'recording'
```

为什么要单独有 `scrubbing`：

- 因为它不是正常连续播放
- 它的事件语义不一样
- 曲线值要跟着当前位置即时更新
- note 是否重触发要有单独规则

---

## 3. Strudel Source

Strudel slot 的定义应该单独立住。

```typescript
interface StrudelSourceNode extends BaseNode {
  kind: 'strudel-source'
  outputs: [SlotId] // audio-stream stereo
}
```

### 当前阶段

- Node/JS 上的 Strudel 引擎产出已经处理好的 audio block
- scheduler 把这些 block 放进 `slotAudioWrites`
- Rust 侧把它写进对应 slot buffer

### 以后迁到 Rust

迁移后只改 node 的执行位置，不改：

- slot id
- edge
- graph 拓扑
- mixer/route 语义

---

## 4. Piano Roll Source

钢琴卷帘窗不是 device，也不是 mixer，它是 source。

```typescript
interface PianoRollSourceNode extends BaseNode {
  kind: 'piano-roll-source'
  pianoRollSlotNumber: number
  outputs: [SlotId] // note-stream
}
```

这里你提到“钢琴卷帘窗自己设定一个 slot 编号（默认 0）”，建议把这个编号建模成：

- `pianoRollSlotNumber`: UI / scheduler 层面的逻辑索引
- `SlotId`: 图里的真实稳定 ID

不要把“编号”直接当系统主键，不然后面插入/删除 slot 会很痛苦。

更重要的是：

- `piano-roll-source` 只代表 note/control 来源
- 它不直接映射到某个 `instrument-device`
- 它和乐器的关系只能通过显式 edge 或独立的绑定规则表达

也就是说，钢琴卷帘窗的存在，不等于“已经选中某个乐器”。

---

## 4.1 Instrument Order 与 Slot Assignment

乐器顺序要单独维护，不能偷懒复用 piano roll slot 顺序。

```typescript
type InstrumentLaneId = string

interface InstrumentLane {
  id: InstrumentLaneId
  order: number
  instrumentNodeId: NodeId
}

interface SlotInstrumentAssignment {
  slotId: SlotId
  instrumentLaneId: InstrumentLaneId
}
```

这里的语义应该固定成：

- `InstrumentLane` 表示“乐器位”或“乐器顺序位”
- `slot` 绑定的是某个 `InstrumentLane`
- 修改乐器时，改变的是这个 `InstrumentLane` 当前挂载的乐器配置
- 最终效果是“整个 slot 的乐器变了”，而不是 piano roll 自己重新指向别的乐器

这样能避免两类耦合：

- 避免 piano roll slot 和 instrument list index 直接耦合
- 避免改乐器时需要重写一堆 note source -> instrument edge

建议把职责拆成：

- `piano-roll-source`: 只产出 note-stream
- `instrument-device`: 只消费 note-stream 并产出 audio-stream
- `InstrumentLane`: 维护当前这个乐器位上挂的是哪一个乐器
- `SlotInstrumentAssignment`: 维护某个运行 slot 当前落到哪个乐器位

---

## 5. Curve Source

曲线 source 跟 piano roll source 确实不一样。

它不是发离散 note，而是输出当前时刻的连续值。

```typescript
interface CurveSourceNode extends BaseNode {
  kind: 'curve-source'
  outputs: [SlotId] // curve-value
  interpolation: 'step' | 'linear' | 'bezier'
}
```

Scheduler 每个 tick 负责：

- 在当前 lookahead 范围内找值变化点
- 或在 block 边界直接生成当前值

Rust 侧建议不直接理解曲线编辑器，只消费“当前值事件”或“automation sample segment”。

---

## 设备层重新设计

## 1. Instrument Device

```typescript
interface InstrumentDeviceNode extends BaseNode {
  kind: 'instrument-device'
  inputs: [SlotId]   // note-stream
  outputs: [SlotId]  // audio-stream stereo
  instrumentId: InstrumentId
}
```

它消费：

- piano roll slot
- arrangement scheduler 产生的 note stream
- preview note stream

输出：

- engine 预处理后的 audio slot

### “slot 就是来自 Node/JS 侧的输出以及被引擎按照类型预处理过后的输出”

建议具体化成两种 slot：

- `logical source slot`: Node/JS 调度产生的 note/curve/audio 输入
- `processed engine slot`: Rust 设备执行后的输出

这样概念更稳，不会把“控制信号 slot”和“设备已渲染后的 audio slot”混为一谈。

---

## 2. Effect Device

```typescript
interface EffectDeviceNode extends BaseNode {
  kind: 'effect-device'
  inputs: [SlotId]   // audio-stream stereo
  outputs: [SlotId]  // audio-stream stereo
  instrumentId: InstrumentId
}
```

Effect device 不直接接 note-stream。

如果以后要做 sidechain，再额外增加：

- main audio input
- sidechain audio input

但当前整体设计先不把 sidechain 做进基础模型。

---

## 3. Mixer Device

Mixer 是独立 node，不等于 effect，也不等于 instrument。

```typescript
interface MixerDeviceNode extends BaseNode {
  kind: 'mixer-device'
  mixerRole: 'channel' | 'group' | 'return' | 'master'
  inputs: SlotId[]
  outputs: [SlotId]
  inserts: NodeId[]
  sends: MixerSendBinding[]
  volumeDb: number
  pan: number
  isMuted: boolean
  isSolo: boolean
}

interface MixerSendBinding {
  sendOutputSlotId: SlotId
  targetInputSlotId: SlotId
  gainDb: number
  tapPoint: 'pre-fader' | 'post-fader'
}
```

### 重要调整

这里不建议先做“mixer 可以直接把另一个 mixer 作为输入”的对象级连接。

依然保持：

- mixer output slot -> mixer input slot

否则模型会分裂成：

- slot 级连接
- mixer 级连接

---

## 4. Output Device

有很多输出设备，这个点必须拆清楚。

### Audio Output Device

```typescript
interface AudioOutputDeviceNode extends BaseNode {
  kind: 'audio-output-device'
  deviceId: string
  inputs: SlotId[]   // audio-stream
  outputs: []
}
```

### MIDI Output Device

```typescript
interface MidiOutputDeviceNode extends BaseNode {
  kind: 'midi-output-device'
  deviceId: string
  inputs: SlotId[]   // midi-stream
  outputs: []
}
```

这两个 output device 不应该归到 mixer 范畴。

---

## 集中定义输入输出类型

建议集中写成一个类型矩阵，不要散在各 node 里猜。

```typescript
type SignalTypeMatrix = {
  'note-stream': {
    producers: ['arrangement-source', 'fragment-source', 'preview-source', 'piano-roll-source']
    consumers: ['instrument-device', 'midi-output-device']
  }
  'curve-value': {
    producers: ['curve-source']
    consumers: ['instrument-device', 'effect-device', 'mixer-device']
  }
  'audio-stream': {
    producers: ['strudel-source', 'instrument-device', 'effect-device', 'mixer-device', 'audio-input-device']
    consumers: ['effect-device', 'mixer-device', 'audio-output-device']
  }
  'midi-stream': {
    producers: ['arrangement-source', 'preview-source', 'midi-input-device']
    consumers: ['midi-output-device', 'instrument-device']
  }
  'trigger-stream': {
    producers: ['preview-source', 'transport-sync']
    consumers: ['instrument-device', 'effect-device', 'strudel-source']
  }
}
```

这张表要成为：

- 项目模型校验器的规则来源
- graph UI 的连线可行性来源
- engine 编译器的类型检查来源

不要把这些规则重复写三遍。

---

## 默认行为

你给的默认行为是合理的，我把它整理成正式规则。

### 默认建图规则

1. 系统初始化时创建一个默认 `AudioOutputDeviceNode`
2. 所有 `audio-stream` source 默认直连这个输出设备
3. 每新增一个 `strudel slot`：
   - 创建 `strudel-source node`
   - 创建它的 `audio output slot`
   - 默认连到 `AudioOutputDeviceNode`
4. 每新增一个 `instrument`：
  - 创建或更新一个 `InstrumentLane`
  - 由这个 lane 挂载当前 instrument 配置
  - lane 对应的 `instrument-device node` 产出自己的 `audio output slot`
   - 默认连到 `AudioOutputDeviceNode`
  - 不自动把某个 `piano-roll slot` 直接映射到它

### 默认绑定规则

1. `piano-roll-source` 默认只创建 note output slot，不自动绑定乐器
2. `instrument-device` 默认由独立的 `InstrumentLane` 顺序管理
3. slot 真正绑定的是 `InstrumentLane`，不是具体乐器实例
4. 当用户替换某个乐器位上的乐器时，保留 slot 与 lane 的关系，只替换该 lane 当前挂载的乐器
5. 只有用户显式建立 edge 或模板规则时，某个 piano roll source 才会驱动某个 instrument-device

### 需要补充的隐含规则

建议把下面几条也定成默认行为：

6. 每新增一个 `curve source`，默认不自动连任何目标，避免误控参数
7. 每新增一个 `effect-device`，默认不独立存在，必须挂在某个 mixer 或手工接线
8. 所有默认自动连线都带一个 `autoCreated = true` 标记，用户手动改线后取消该标记

否则以后很难区分：

- 哪些线是系统补的
- 哪些线是用户明确设计的

---

## 推荐的运行时编译模型

项目层和 Rust 执行层之间，建议引入一个明确的中间层：

```typescript
interface RuntimeGraphPlan {
  slots: CompiledSlot[]
  nodes: CompiledNode[]
  edges: CompiledEdge[]
  executionOrder: NodeId[]
  audioOutputNodeIds: NodeId[]
  midiOutputNodeIds: NodeId[]
}
```

### 编译步骤

1. 校验 graph 是否 DAG
2. 校验 slot type 是否匹配
3. 计算默认自动连线
4. 拓扑排序
5. 为每个 `audio-stream slot` 分配固定 buffer
6. 为每个 `curve-value slot` 分配 block value / event lane
7. 为每个 `note-stream slot` 分配事件队列
8. 生成 Rust 可直接加载的 plan

### Rust block 执行顺序

每个 buffer block：

1. 读取来自 Node/JS scheduler 的事件包
2. 写入 source slots
3. 按 `executionOrder` 执行 nodes
4. `audio-output-device` 收集并送入主设备
5. `midi-output-device` 发出 MIDI
6. meter / runtime info 写回共享状态

---

## 需要补上的关键点

## 1. Scrub 语义

你提到“预览播放模式下时间轴人为移动”。

这里其实有两种完全不同的行为，必须选一种：

- `定位式 scrub`: 只更新曲线当前值和播放头位置，不重触发 note
- `试听式 scrub`: 拖动时允许触发短 note / sample preview

建议默认：

- 曲线跟着位置即时更新
- note 不自动重触发
- 单独有 `audition scrub` 模式再允许触发

## 2. Curve 输出是事件还是样本段

有两种做法：

- scheduler 每 tick 发当前值事件
- scheduler 发一个 block 对应的 value segment

从 Rust 执行角度看，第二种更稳，因为：

- 更贴近 block 执行
- 曲线不会受 tick 抖动影响

建议长期方案：

- `curve-value` 在控制平面概念上还是 slot
- 但编译到执行层时变成 per-block automation segment

## 3. Strudel 输出粒度

这里也有两个可能：

- Strudel 每 tick 输出小块 audio
- Strudel 直接作为一个持续 source，每 block 填充 audio slot

如果你后面想把 Strudel 移到 Rust，第二种更统一。

建议语义：

- Strudel source 在运行时等价于 audio generator node
- JS 版本先通过 `slotAudioWrites` 模拟
- Rust 版本以后直接在 node 内填充 slot buffer

## 4. MIDI 是否只是一类 output device，还是也要作为 control graph 一部分

我倾向于：

- `midi-stream` 作为独立 signal type 保留在统一图里
- MIDI output device 只是它的一种消费者

这样以后外部 MIDI 输入也能进入统一 graph。

---

## 应该立刻定死的约束

1. graph 只允许 DAG
2. slot id 是稳定主键，slot 编号只是 UI 逻辑编号
3. 所有信号统一走 slot/edge，不允许出现第二套“隐式直连”机制
4. audio / note / curve / midi 是统一图中的不同 signal type
5. output device 不是 mixer
6. Strudel 是独立 audio source node，不伪装成 piano roll 或 instrument

---

## 推荐的下一步

如果按这套继续实现，建议顺序是：

### Phase 1

- 重写 `project-model`：加入 `nodes` / `slots` / `edges`
- 把 `Instrument` 从“直接可播放对象”降成 `instrument-device node` 的配置来源
- 加入 `RuntimeControlState` 与 `TransportMode`

### Phase 2

- 在 Node/JS 增加 `SlotSignalBuilder`
- 重写现有 `PatternScheduler` 成统一 scheduler
- 明确输出 `noteEvents` / `curveSegments` / `slotAudioWrites`

### Phase 3

- Rust 侧把当前 sampler/vst/effect runtime slot 接到统一 `RuntimeGraphPlan`
- `audio-output-device` 接管主设备输出
- `midi-output-device` 接管 MIDI 外设输出

### Phase 4

- 再在这个基础上做 mixer UI / routing UI / default auto wiring 可视化

---

## 当前仍未拍板的问题

### 1. 时间轴 scrub 时，默认是否不重触发 note，只更新曲线与当前位置？

当前状态：未定。

建议默认：

- 曲线跟着位置即时更新
- note 不自动重触发
- 单独有 `audition scrub` 模式再允许触发

### 2. `curve-value` 进 Rust 执行层时，是否接受“编译成 per-block automation segment”，而不是每个 tick 单发当前值？

当前状态：未定。

建议默认：

- 控制平面仍然保留 `curve-value slot`
- 执行平面把它编译成 per-block automation segment

### 3. `effect-device` 是否允许直接裸连线存在，还是先要求都要接在 mixer/device graph 中的 audio-stream 路径上？

当前状态：未定。

建议默认：

- 允许裸连线
- 但它仍然只是统一 graph 里的普通 node
- 不允许再额外引入第二套 insert-only 专用机制

### 已确认约束

下面这点已经确认，不再作为开放问题：

- 乐器顺序单独维护
- slot 绑定的是独立的乐器位，不是钢琴卷帘窗
- 改乐器时，最终效果是整个 slot 的乐器改变
- 钢琴卷帘窗不直接映射到乐器上
