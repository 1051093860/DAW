# DAW 项目概述与技术选型

## 产品定位

桌面形态的音乐创作宿主，图形化编曲（FL Studio / Cubase 风格）与 Livecoding（Strudel / Tidal 风格）深度融合。不是网页播放器，不是插件效果器，是一个完整的创作环境。

---

## 技术选型确认（已定）

| 层 | 技术 | 决策原因 |
|----|------|---------|
| 桌面壳 | **Electron** | 生态成熟，DevTools 调试方便，1 人团队维护成本低 |
| UI 框架 | **React + TypeScript** | 组件生态完整，类型安全 |
| 时间线渲染 | **PixiJS v8** | WebGL/WebGPU 加速，成熟的 Sprite/Graphics API |
| 代码编辑器 | **Monaco Editor** | VS Code 同款，语言服务扩展能力强 |
| 状态管理 | **Zustand + Immer** | 轻量，支持 produce 生成 undo/redo patch |
| 音频引擎 | **Rust (CPAL + ASIO)** | 原生 RT 线程，Windows ASIO 低延迟必须原生实现 |
| Electron ↔ Rust 桥 | **napi-rs** | 将 Rust 编译为 `.node` native addon，零跨进程序列化开销 |
| Livecoding 语言 | **Strudel（JS） + 自定义 DSL + Lua + Python** | Strudel 生态复用；DSL 用于结构化双向同步；Lua/Python 均通过 WASM 嵌入，沙箱隔离 |
| 目标平台 | **Windows 优先**（后续 macOS） | ASIO 驱动、HWND 插件 UI 嵌入均为 Windows 特有 |

---

## 文档索引

| 文件 | 内容 |
|------|------|
| [01-architecture.md](01-architecture.md) | 分层架构 + 模块划分 + 目录结构 |
| [02-process-threads.md](02-process-threads.md) | 进程线程模型 + napi-rs IPC + ASIO |
| [03-data-model.md](03-data-model.md) | 核心数据结构 |
| [04-time-system.md](04-time-system.md) | 三重时间坐标 + TempoMap + Cycle 调度 |
| [05-livecoding-sync.md](05-livecoding-sync.md) | LiveAST Bridge 双向同步方案 |
| [06-ui-layout.md](06-ui-layout.md) | UI 架构 + 面板布局 + PixiJS 渲染区划分 |
| [07-mvp-roadmap.md](07-mvp-roadmap.md) | MVP 分阶段实现计划 |
| [08-risks.md](08-risks.md) | 风险与已知难点 |

---

## 架构全景图

```
┌─────────────────────────────────────────────────────────┐
│  Electron BrowserWindow (Chromium)                      │
│  ┌───────────────────────────────────────────────────┐  │
│  │  React UI  ·  PixiJS Canvas  ·  Monaco Editor    │  │
│  └──────────────────────┬────────────────────────────┘  │
│                         │ napi-rs (.node addon)          │
│  Electron Main Process  │                               │
│  ┌──────────────────────▼────────────────────────────┐  │
│  │  Rust Audio Engine (audio-engine.node)            │  │
│  │  ┌──────────────┐  ┌──────────┐  ┌────────────┐  │  │
│  │  │  Scheduler   │  │  Graph   │  │  ASIO / RT │  │  │
│  │  │  Thread      │  │  Nodes   │  │  Thread    │  │  │
│  │  └──────────────┘  └──────────┘  └────────────┘  │  │
│  └───────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────┘
         ↕ (未来 MVP3: 独立进程 Plugin Bridge)
┌─────────────────────────────────────────────────────────┐
│  plugin-host.exe  (VST3 / CLAP 沙箱进程)                │
└─────────────────────────────────────────────────────────┘
```

---

## 核心设计原则

1. **UI 状态与音频状态严格隔离** — 两套状态通过明确的 IPC 接口同步，不共享对象引用
2. **代码是双向的，但有限制** — 结构化代码片段双向同步；自由形式代码单向（代码→图形）
3. **从第一天建立数据边界** — `project-model` 包不依赖任何 UI 或引擎，是唯一数据真相
4. **实时线程零分配** — RT 线程预分配所有 buffer，禁止任何 heap 分配和阻塞调用
