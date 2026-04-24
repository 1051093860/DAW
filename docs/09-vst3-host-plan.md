# VST3 Rust Host Plan

## 当前结论

- Windows 上真实 VST3 需要先解析 bundle 路径，再定位 `Contents/x86_64-win/<PluginName>.vst3` 二进制。
- 现阶段最短可用路径不是先扩 JS，而是先把 Rust 侧 host 链路打通：`bundle 解析 -> factory -> component/controller -> bus/parameter/program 枚举 -> offline process -> 接入实时 render loop`。
- 当前仓库没有任何 `.vst3` 测试样本，只有 `.dll`。因此本阶段能完成的是 host 实现、离线渲染工具和实时音频接入设计；真实插件发声验证仍然需要一份 x64 `.vst3` 样本。

## 先做 In-Process Host

- 第 1 阶段继续放在 `native/audio-engine` 内部完成。
- 原因不是最终架构最优，而是这是最短的“先响起来”路径。
- `audio-engine` 已经有 CPAL 输出线程、命令队列和事件调度，先把 VST3 processor 挂进现有 render loop，最容易得到第一条可听见的信号链。

## 实时音频接入方式

- 配置线程负责所有慢操作：解析 VST3 bundle、动态加载 DLL、创建 component/controller、枚举总线/参数、恢复状态、分配音频 buffer。
- 实时线程只做固定大小 block 的 `process()` 调用，不做任何动态分配、磁盘 IO、动态库加载或锁等待。
- 每个 VST instrument slot 在 Rust 内部拆成两层：
  - `ConfiguredHost`: 非实时对象，拥有 library/factory/component/controller/state。
  - `PreparedProcessSlot`: 实时对象，拥有已经分配好的输入输出 buffer、事件列表、speaker arrangement、block size、sample rate。
- JS/TS 侧只负责持久化 `pluginStorage`，不直接持有运行时实例。

## Render Loop 接线

- `EngineCommand::ConfigureVst3` 不再只存路径，而是创建或替换完整的 `PreparedProcessSlot`。
- scheduler 继续发 note event，但对 VST slot 需要转成 VST3 `EventList` 的 `NoteOnEvent`/`NoteOffEvent`。
- 每个 block 内部执行顺序：
  1. 消化控制线程投递过来的 ready slot。
  2. 收集当前 block 内属于该 slot 的 note events。
  3. 调用 VST3 `process()` 输出 block。
  4. 把插件输出混到主 stereo buffer。
- 对效果器 slot，输入来自图节点上游 buffer；对乐器 slot，输入音频 bus 可保持静音，仅使用 event bus。

## 为什么暂时不先拆 `plugin-host`

- 文档中的独立 `plugin-host` 仍然是正确方向，尤其是崩溃隔离、不同架构桥接和 UI 沙箱。
- 但在“先响”阶段，先拆进程会同时引入 IPC 协议、共享内存音频 ring buffer、跨进程参数/状态同步和窗口托管，变量太多。
- 因此阶段划分应是：
  1. In-process VST3 host 在 `audio-engine` 跑通声音。
  2. 确认参数、状态恢复、块处理稳定后，再抽出 `native/plugin-host`。

## 当前新增工具

- `cargo run --manifest-path native/audio-engine/Cargo.toml --bin vst3-probe -- inspect <plugin-path>`
  - 验证 bundle 解析
  - 枚举 factory class
  - 创建 component/controller
  - 打印 bus / parameter / program list
- `cargo run --manifest-path native/audio-engine/Cargo.toml --bin vst3-probe -- render-note <plugin-path> <output-wav>`
  - 以离线模式发送一个 MIDI note
  - 调用 VST3 `process()`
  - 写出浮点 WAV

## 进入下一步前的阻塞项

- 需要至少一份可加载的 x64 `.vst3` 插件样本。
- 没有样本时可以验证编译、接口连线和离线渲染路径，但无法确认真实插件是否能成功出声。