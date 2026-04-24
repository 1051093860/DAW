# 分层架构 · 模块划分 · 目录结构

## 分层设计

```
┌────────────────────────────────────────────────┐
│  Layer 4: Shell（Electron 壳）                  │
│  原生菜单 · 文件系统 · 窗口管理 · 安全桥接         │
├────────────────────────────────────────────────┤
│  Layer 3: UI（React + PixiJS + Monaco）         │
│  渲染视图 · 用户交互 · 派发 Action              │
├────────────────────────────────────────────────┤
│  Layer 2: Project Model（纯 TS）               │
│  数据真相 · Undo/Redo · 序列化                  │
├────────────────────────────────────────────────┤
│  Layer 1: Engine（Rust napi-rs addon）          │
│  实时音频渲染 · Pattern 调度 · 设备 I/O         │
└────────────────────────────────────────────────┘
```

**为什么 Model 层独立？**

UI 需要`Track[]`来渲染轨道列表；引擎需要相同的`Track[]`来调度音频。如果两者直接耦合，任何数据变更都可能在错误时机触发另一侧。Model 层作为唯一真相，由 UI 派发 Action 修改，引擎通过 napi-rs 接口订阅变更快照。

---

## Monorepo 目录结构

```
daw-host/
├── apps/
│   └── desktop/                    # Electron 应用入口
│       ├── electron/
│       │   ├── main.ts             # Main Process：窗口、菜单、文件对话框
│       │   └── preload.ts          # contextBridge + native audio bridge
│       ├── src/                    # Renderer Process (React)
│       │   ├── App.tsx
│       │   ├── shell/              # 菜单栏、状态栏、窗口标题栏
│       │   └── layout/             # Dock 面板布局系统
│       └── electron-builder.yml
│
├── packages/
│   ├── project-model/              # 核心数据模型（纯 TS，零依赖）
│   │   └── src/
│   │       ├── entities/           # Project / Track / Pattern / Clip ...
│   │       ├── operations/         # 纯函数操作（用于 undo/redo）
│   │       └── serialization/      # JSON 序列化 + schema 版本迁移
│   │
│   ├── engine-api/                 # Rust 引擎的 TS 类型定义 + napi 封装
│   │   └── src/
│   │       ├── types.ts            # 与 Rust 结构体对齐的 TS 类型
│   │       ├── transport.ts        # play / stop / seek / setBpm
│   │       ├── parameter.ts        # 参数读写接口
│   │       └── native-loader.ts    # 加载 .node addon
│   │
│   ├── timeline-editor/            # PixiJS 编排器（Arrangement）
│   │   └── src/
│   │       ├── arrangement/        # 编排器 Canvas 组件
│   │       ├── automation/         # 自动化曲线编辑器
│   │       └── shared/             # 时间轴基础（缩放、吸附、网格、虚拟化）
│   │
│   ├── piano-roll-editor/          # PixiJS 钢琴卷帘窗编辑器
│   │   └── src/
│   │       ├── PianoRollView.tsx
│   │       ├── PianoRollApp.ts
│   │       └── NoteSprite.ts
│   │
│   ├── livecoding/                 # Livecoding 系统
│   │   └── src/
│   │       ├── runtime/            # Strudel runtime 接入 + Lua VM（wasmoon）+ Python VM（Pyodide）
│   │       ├── compiler/           # 各语言 → LiveIR 编译器
│   │       ├── live-ir/            # LiveIR 数据结构
│   │       ├── live-ast/           # LiveAST（结构化双向同步核心）
│   │       ├── block-detector/     # 从源码中识别 LiveBlock
│   │       ├── binding/            # 变量 → Parameter 绑定系统
│   │       └── monaco-extension/  # 语言支持、语法高亮、gutter 图标
│   │
│   ├── ui/                         # React 普通 UI 组件
│   │   └── src/
│   │       ├── inspector/          # 右侧参数面板
│   │       ├── mixer/              # Mixer 通道条
│   │       ├── toolbar/            # 工具栏
│   │       ├── device-rack/        # 设备链 UI
│   │       └── common/             # Knob / Fader / Meter 通用控件
│   │
│   ├── store/                      # 全局状态（Zustand）
│   │   └── src/
│   │       ├── project-store.ts    # 工程数据（由 project-model 支撑）
│   │       ├── ui-store.ts         # 纯 UI 状态（选中项、缩放、面板）
│   │       ├── transport-store.ts  # 播放头、BPM、循环区间
│   │       └── history.ts          # Undo/Redo 中间件
│   │
│   └── shared-types/               # 跨包基础类型（ID、几何、时间）
│
├── native/
│   ├── audio-engine/               # Rust 音频引擎（编译为 .node）
│   │   └── src/
│   │       ├── lib.rs              # napi-rs 导出入口
│   │       ├── engine.rs           # AudioEngine 主结构
│   │       ├── graph/              # AudioGraph 节点图
│   │       ├── scheduler/          # Pattern / Clip 调度器
│   │       ├── tempo_map.rs        # beat ↔ sample 转换
│   │       ├── parameters/         # 参数系统（AtomicF32 数组）
│   │       ├── devices/            # 内置音源 / FX
│   │       └── asio/               # Windows ASIO 后端
│   │
│   └── plugin-host/                # 未来 MVP3：VST3/CLAP 桥进程
│
├── tools/
│   └── project-migrator/           # 工程文件版本迁移工具
│
├── pnpm-workspace.yaml
├── turbo.json                      # Turborepo 构建编排
└── Cargo.workspace.toml
```

---

## 各模块职责说明

| 模块 | 职责 | 依赖 |
|------|------|------|
| `project-model` | 数据真相，零 UI 依赖，可单独测试 | 无 |
| `engine-api` | Rust 引擎的 TS 接口契约 | `project-model`（类型复用） |
| `timeline-editor` | Arrangement Canvas 渲染，触发 store action | `project-model`, `store` |
| `piano-roll-editor` | Piano Roll Canvas 渲染与编辑工具 | `project-model`, `store` |
| `livecoding` | 代码运行时 + LiveAST 桥 | `project-model`, `store` |
| `ui` | React 表单式 UI 组件 | `project-model`, `store` |
| `store` | 唯一 UI 状态中枢（project/history/transport/ui） | `project-model`, `engine-api` |
| `audio-engine` (Rust) | 实时音频，不直接访问 UI | 无 TS 依赖 |
| `desktop` (Electron) | 组装模块，处理 OS 集成；main 不保存业务状态 | 所有包 |

---

## 当前实现边界（2026-04）

- `project`、`history`、`transport`、窗口内 UI 状态都在 renderer 的 Zustand store 中。
- Electron main 只负责窗口创建、菜单命令、文件保存/加载；不持有工程快照，也不持有 undo/redo。
- native `audio-engine.node` 由 `preload.ts` 懒加载并通过 `contextBridge` 暴露给 renderer，避免把音频控制链路压在 main 进程 IPC 上。
- renderer 通过 `useAudioEngine()` 驱动 `play/stop/schedule/getPlayheadSample`，Rust 引擎仍然是唯一音频执行体。
