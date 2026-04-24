# MVP1 总览

**目标**：能创建轨道 → 放 Clip → 画 MIDI note → 听到声音 → 播放/暂停。

## 子文档索引

| 文件 | 内容 |
|------|------|
| [01-project-setup.md](01-project-setup.md) | monorepo 脚手架 + Electron 窗口 |
| [02-data-model.md](02-data-model.md) | project-model + store + undo/redo |
| [03-arrangement.md](03-arrangement.md) | PixiJS 编排器 |
| [04-piano-roll.md](04-piano-roll.md) | PixiJS 钢琴卷帘窗 |
| [05-rust-engine.md](05-rust-engine.md) | Rust 音频引擎 + napi-rs |

## 验收标准

- [x] 工程文件可保存/加载（JSON）
- [x] 编排器可放置 Clip、拖拽、调整长度
- [x] Piano Roll 可画 Note、移动、删除
- [x] 从 WASAPI 输出声音（内置 Sine 合成器）
- [x] Transport play / stop / 播放头跟随
- [x] Ctrl+Z / Ctrl+Y undo/redo 可用

## 当前实现说明

- Arrangement 主编辑区位于主窗口，空白轨道区域双击可创建 Clip。
- 双击 Clip 会打开独立 Piano Roll 窗口，而不是在主窗口中心面板切换。
- Piano Roll 的编辑命令由主窗口统一提交，因此 undo/redo 仍以主窗口历史为准。
- Piano Roll 编辑器已拆分为独立包 `@daw/piano-roll-editor`，窗口标题栏内置 `Select/Pencil/Erase/Snap/Quantize` 工具。
- `project/history/transport` 保持在 renderer store；Electron main 只负责 shell，native 音频桥接位于 preload。

## 技术栈版本锁定

```
electron:        36.x
react:           19.x
typescript:      5.7.x
pixi.js:         8.x
zustand:         5.x
immer:           10.x
@napi-rs/cli:    3.x
cpal:            0.15.x  (Rust)
napi:            2.x     (Rust)
```

## 禁止在 MVP1 做的事

- Livecoding 任何功能
- Automation 曲线
- Mixer 路由
- 插件（VST/CLAP）
- Loop 播放
- ASIO（先用 WASAPI，ASIO 留 feature flag）
