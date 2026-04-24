# MVP 分阶段实现计划

1 人独立开发，优先"两个闭环同步推进"（图形编曲 + Livecoding）。

---

## 总体时间线

```
MVP1 (M1-M3)  ────── MVP1.5 (M4) ────── MVP2 (M5-M7) ────── MVP3 (M8+)
图形闭环                Livecoding            双向同步               插件
```

---

## MVP1：图形编曲最小闭环（约 3 个月）

### 目标

能创建轨道、放置 Clip、在 Piano Roll 画 MIDI note、听到声音、播放/暂停。

### 范围内

**Electron 壳**
- [ ] 主窗口 + 菜单栏（File/Edit/View/Transport）
- [ ] React 基础布局（MenuBar / Toolbar / StatusBar / 三栏 Dock 骨架）
- [ ] 文件保存/加载（JSON 工程文件）

**数据模型**
- [ ] `packages/project-model`：Project / Track / Pattern / Clip / Note 完整定义
- [ ] `packages/store`：Zustand + Immer，project-store / ui-store / transport-store
- [ ] Undo/Redo 中间件（Operation + Inverse，不是快照）

**Arrangement（PixiJS）**
- [ ] 轨道行渲染（颜色、高度、名称）
- [ ] Clip 渲染（矩形 + 名称 + mini note preview）
- [ ] Clip 拖拽（左右移动、复制 Ctrl+D）
- [ ] Clip 尾部拖拽（调整长度）
- [ ] 时间吸附（1/4、1/8、1/16、关闭）
- [ ] 框选（多选 Clip）
- [ ] 时间轴缩放（Ctrl+滚轮）
- [ ] 播放头（每帧更新，从 Rust AtomicF64 读取）

**Piano Roll（PixiJS）**
- [ ] Note 绘制（铅笔工具）
- [ ] Note 选中/移动/删除
- [ ] Note 长度调整
- [ ] 量化（Q 键）
- [ ] 键盘预览（左侧钢琴键，点击试音）

**Rust 音频引擎（CPAL + ASIO）**
- [ ] napi-rs 基础桥接编译通过
- [ ] ASIO 设备枚举 + 初始化
- [ ] 内置简单多波形合成器（Sine / Saw / Square）
- [ ] Pattern 调度（beat-accurate MIDI 触发）
- [ ] Transport play/stop/seek

**暂不做**
- Livecoding 任何功能
- Automation 曲线编辑
- Mixer 路由
- 任何插件
- Loop 播放（只做一次性播放）

### 技术风险（MVP1）

1. **napi-rs 在 Windows 上的 ASIO 编译**：ASIO SDK 需手动下载放置，CI/CD 复杂。建议先用 WASAPI 后端，ASIO 作为可选 feature。
2. **PixiJS v8 breaking changes**：v8 API 与 v7 差异较大，前期需要验证 `Graphics.roundRect()`、文字渲染等基础功能。
3. **Electron + napi-rs 打包**：需要 `electron-builder` 配合 `@napi-rs/cli` 的 postinstall 脚本，配置相对复杂。

---

## MVP1.5：Livecoding 闭环（约 1 个月，不做双向同步）

> 目标：写代码能听到声音，暂不联动图形。

### 范围内

- [ ] `packages/livecoding/runtime`：Strudel runtime 嵌入（官方 `@strudel/core` 包）
- [ ] 底部 LiveCode 面板 + Monaco Editor 挂载
- [ ] CycleScheduler：Strudel Arc → Project Beat 转换
- [ ] 代码修改 → 重新编译 → Scheduler 热替换（cycle 对齐，不打断当前 cycle）
- [ ] Lua runtime（wasmoon）+ 基础 `daw.steps()` API
- [ ] Python runtime（Pyodide Web Worker）+ 同等 `daw.steps()` API
- [ ] 基本错误提示（Monaco squiggle + Console 面板错误日志）

**暂不做**
- LiveAST / 双向同步
- LiveBlock 识别
- 变量绑定到 Parameter
- 代码 Pattern 在 Arrangement 中显示

---

## MVP2：双向同步深度集成（约 3 个月）

### 目标

代码 Pattern 出现在编排器中，改 Piano Roll ↔ 改代码 双向同步，变量可绑定参数。

### 范围内

**LiveAST Bridge**
- [ ] DAW-DSL 解析器（`packages/livecoding/compiler`）
- [ ] `StepSequenceExpr` ↔ NoteSequence 双向转换
- [ ] Monaco 增量 diff 更新（光标保持）
- [ ] `isStructured` 标记 + 编辑器 gutter 图标（橙色=structured，灰色=opaque）
- [ ] Piano Roll 编辑触发 AST 重建 + Monaco 更新

**LiveBlock 在 Arrangement 中显示**
- [ ] `$name: ...` 语句自动创建对应 Pattern
- [ ] Arrangement 中 code-derived Clip 的特殊渲染（斜线纹理表示代码来源）
- [ ] 点击 code-derived Clip 时跳转到 Monaco 对应行

**变量绑定**
- [ ] Inspector "Code Bindings" 面板
- [ ] 拖拽变量名 → Parameter 旋钮 完成绑定
- [ ] 绑定后参数旋钮显示来源标记
- [ ] `code-variable` ModSource 运行时计算

**Automation Curve Editor（基础版）**
- [ ] AutomationLane 在轨道下方展开
- [ ] 点击添加 point，拖拽移动，双击删除
- [ ] 线性插值（贝塞尔留到 MVP3）

### 技术风险（MVP2）

1. **双向同步的边缘情况**：用户在 structured 代码中加注释后，重建 AST 可能丢失注释。解决：在 AST 节点中保留 `leadingComments` 字段。
2. **Monaco diff 更新的光标抖动**：`executeEdits` 在大量变更时可能重置光标。需要在更新前保存 selection，更新后恢复。
3. **Strudel + DAW-DSL 混用时的块边界检测**：需要一个健壮的 `block-detector`，能正确识别 `$name:` 语句的开始和结束。

---

## MVP3：插件与高级路由（M8+，按需排期）

### 目标

能加载 VST3 插件，完整 Mixer 路由，高级 automation。

### 范围内

- [ ] `native/plugin-host`：独立进程，VST3 加载 / 参数 / 音频（via 共享内存）
- [ ] 插件 UI：独立原生 OS 窗口（不嵌入 WebView）
- [ ] Device Rack UI 中的插件槽 + 打开/关闭窗口
- [ ] 完整 RoutingGraph UI（可视化连线图，React Flow 或 PixiJS 自绘）
- [ ] Mixer 通道条 + 发送
- [ ] Automation Curve 贝塞尔插值
- [ ] Sidechain 调制源

### 暂不做

- 多机器协作
- 云端工程同步
- macOS/Linux（先满足 Windows）

---

## 每阶段的"完成标准"

| 阶段 | 验收标准 |
|------|---------|
| MVP1 | 能保存/加载工程，能在 Piano Roll 画 4 小节旋律并从 ASIO 输出声音 |
| MVP1.5 | 能在 LiveCode 面板写 Strudel 代码实时听到节拍变化 |
| MVP2 | 改 Piano Roll 中的 note → Monaco 代码实时更新；改代码 → Piano Roll 更新 |
| MVP3 | 能加载一个 VST3 插件并在混音器中使用 |
