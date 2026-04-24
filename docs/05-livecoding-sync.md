# Livecoding 双向同步 · LiveAST Bridge

这是整个系统中技术复杂度最高的模块。

---

## 核心挑战

用户选择了**完全双向同步**：
- 改代码 → Piano Roll 更新（容易）
- 改 Piano Roll → 代码更新（难：需要从 NoteSequence 反推代码结构）

**不可行的方案：** 从任意 Note 列表生成 Strudel 字符串（信息损失，无法保留用户的代码风格、变量名、注释）。

**可行的方案：** 定义 **Structured Code Subset（结构化代码子集）**，在此子集内 AST ↔ NoteSequence 有双射。

---

## 双向同步架构：LiveAST Bridge

```
┌──────────────────┐         ┌──────────────────┐
│   Monaco Editor  │         │   Piano Roll     │
│   (代码文本)      │         │   (Note 列表)    │
└────────┬─────────┘         └──────────┬───────┘
         │ parse                        │ reconstruct
         ▼                              ▼
┌──────────────────────────────────────────────────┐
│              LiveAST（结构化 AST）                 │
│                                                  │
│  StructuredPattern {                             │
│    name: "bd",                                   │
│    steps: [                                      │
│      StepNote { pitch: 36, vel: 100 },           │
│      StepRest {},                                │
│      StepNote { pitch: 38, vel: 80 },            │
│      StepRest {},                                │
│    ]                                             │
│  }                                               │
└──────────────────────────────────────────────────┘
         │ compile                      │ diff→patch
         ▼                              ▼
┌──────────────────┐         ┌──────────────────┐
│     LiveIR       │         │  NoteSequence    │
│   (调度事件)      │         │  (Pattern.notes) │
└──────────────────┘         └──────────────────┘
```

---

## Structured Code Subset（DSL）

不使用原始 Strudel 语法作为双向同步的基础，而是定义一个**DAW-DSL**（自定义 DSL），它是 Strudel 的结构化子集，拥有明确的 AST 规范。

```
// DAW-DSL 示例（可双向同步）
$bd: steps([C2, ~, D2, ~, C2, ~, D2, E2], vel=[100, ~, 80, ~, 90, ~, 70, 60])

// Strudel 自由语法示例（只能单向：代码→图形）
$fx: s("bd sd").speed(sine(0.5).range(0.5, 2.0))
```

### DSL 语法规范

```ebnf
program       = statement*
statement     = '$' identifier ':' expression
expression    = step_expr | transform_expr | strudel_expr

step_expr     = 'steps(' step_list (',' prop_list)? ')'
step_list     = '[' step (',' step)* ']'
step          = note | '~' | chord | rest_group
note          = pitch (':' duration)?
pitch         = note_name octave | midi_number
chord         = '[' note+ ']'

transform_expr = expression transform+
transform     = '.rev()' | '.every(' number ',' expression ')' | ...

strudel_expr  = RAW_STRING   // 自由 Strudel，仅单向
```

---

## 四种代码状态

| 状态 | 说明 | Piano Roll | 代码可编辑 |
|------|------|-----------|-----------|
| `structured` | DAW-DSL，AST 完整，双向同步可用 | 可读写 | 可读写 |
| `code-primary` | 自由 Strudel，单向同步 | 只读预览 | 可读写 |
| `detached` | 用户手动解除关联，notes 独立 | 可读写 | 只读（快照） |
| `empty` | 新建 Pattern，尚无代码关联 | 可读写 | - |

用户在 Piano Roll 编辑 `structured` Pattern 时，系统自动将变更写回 LiveAST，再生成 DSL 文本更新 Monaco（使用 delta/diff 更新，保留光标位置）。

---

## 数据结构：LiveAST

```typescript
// packages/livecoding/src/live-ast/types.ts

type LiveAST = StructuredStatement[]

interface StructuredStatement {
  id: LiveBlockId
  name: string                           // $ 后的变量名
  expression: ASTExpression
  // 关联的图形对象
  patternId?: PatternId
}

type ASTExpression =
  | StepSequenceExpr
  | TransformExpr
  | OpaqueExpr                           // 自由 Strudel，不可双向

interface StepSequenceExpr {
  kind: 'steps'
  steps: ASTStep[]
  velocities?: (number | null)[]         // null = 继承默认
  probabilities?: (number | null)[]
  subdivision: number                    // 几个 step 占一个 cycle（默认 steps.length）
}

type ASTStep =
  | { kind: 'note';  pitch: number; duration: number }
  | { kind: 'rest' }
  | { kind: 'chord'; pitches: number[] }

interface TransformExpr {
  kind: 'transform'
  source: ASTExpression
  transforms: ASTTransform[]
}

interface OpaqueExpr {
  kind: 'opaque'
  sourceText: string                     // 原始 Strudel 代码，不解析内部
}
```

---

## 双向同步算法

### 代码 → LiveAST → NoteSequence（向下）

```typescript
// packages/livecoding/src/compiler/dsl-compiler.ts
function compileToLiveAST(source: string): LiveAST {
  const tokens = tokenize(source)
  const ast = parse(tokens)              // 生成 LiveAST，opaque 部分保留原文
  return ast
}

function astToNoteSequence(expr: StepSequenceExpr, beatsPerCycle: number): Note[] {
  const notes: Note[] = []
  const stepDuration = beatsPerCycle / expr.subdivision
  expr.steps.forEach((step, i) => {
    if (step.kind === 'note') {
      notes.push({
        startBeat: i * stepDuration,
        durationBeats: step.duration * stepDuration,
        pitch: step.pitch,
        velocity: expr.velocities?.[i] ?? 100,
        probability: expr.probabilities?.[i] ?? 1.0,
        microTimingOffset: 0,
        id: `${i}`,
      })
    }
  })
  return notes
}
```

### Piano Roll → LiveAST → 代码（向上）

```typescript
// packages/livecoding/src/live-ast/reconstruct.ts
function noteSequenceToAST(
  notes: Note[],
  currentAST: StepSequenceExpr,     // 保留原有 AST 结构，只修改内容
  beatsPerCycle: number,
): StepSequenceExpr {
  const stepDuration = beatsPerCycle / currentAST.subdivision
  const newSteps: ASTStep[] = new Array(currentAST.subdivision).fill({ kind: 'rest' })

  for (const note of notes) {
    const stepIndex = Math.round(note.startBeat / stepDuration)
    if (stepIndex < currentAST.subdivision) {
      newSteps[stepIndex] = { kind: 'note', pitch: note.pitch, duration: note.durationBeats / stepDuration }
    }
  }
  return { ...currentAST, steps: newSteps }
}

function astToSource(ast: LiveAST): string {
  // AST 序列化回 DSL 文本
  // 关键：保留未修改 statement 的原始 sourceText（减少 Monaco diff 噪音）
  return ast.map(stmt => serializeStatement(stmt)).join('\n')
}
```

### Monaco 增量更新（避免光标跳位）

```typescript
// packages/livecoding/src/monaco-extension/source-updater.ts
function updateEditorWithDiff(
  editor: monaco.editor.IStandaloneCodeEditor,
  oldSource: string,
  newSource: string,
) {
  // 使用 diff 算法找到最小编辑集
  const edits = computeMinimalEdits(oldSource, newSource)
  editor.executeEdits('liveast-sync', edits)  // Monaco 内置，保留 undo 历史和光标
}
```

---

## Lua & Python 嵌入运行时

### 设计原则

两种语言均通过 **WebAssembly** 嵌入，运行在沙箱内，不依赖系统安装的运行时，不能访问文件系统或网络（WASM 能力边界决定）。

| 语言 | 嵌入方案 | 运行位置 | 体积 | 沙箱 |
|------|---------|---------|------|------|
| Lua 5.4 | [wasmoon](https://github.com/nicolo-ribaudo/wasmoon) | Renderer Process（同步） | ~300KB | WASM |
| Python 3.12 | [Pyodide](https://pyodide.org) | **Dedicated Web Worker** | ~20MB（懒加载） | WASM + Worker |

**为什么 Python 必须放 Web Worker？**

Pyodide 初始化耗时约 2–4 秒（加载 WASM + stdlib），且 Python 脚本可能有长时间计算（无限循环等）。放在 Web Worker 中：
1. 不阻塞 UI 线程
2. 出现死循环可以 `worker.terminate()` 强杀
3. 可以在 Worker 内部直接跑 Pyodide 的 `runPythonAsync()`

Lua 体积小、执行快，放在 Renderer Process 同步执行即可。

---

### 统一 ScriptRuntime 接口

```typescript
// packages/livecoding/src/runtime/script-runtime.ts

interface ScriptRuntime {
  language: 'lua' | 'python'
  /** 执行代码，返回 LiveIR（或抛出 ScriptError） */
  eval(source: string): Promise<LiveIR>
  /** 热替换：cycle 对齐后更新代码，不打断当前 cycle */
  hotReload(source: string): Promise<void>
  /** 释放资源（Pyodide Worker terminate） */
  dispose(): void
}
```

---

### Lua Runtime

```typescript
// packages/livecoding/src/runtime/lua-runtime.ts
import { LuaFactory } from 'wasmoon'

export class LuaRuntime implements ScriptRuntime {
  readonly language = 'lua' as const
  private lua!: LuaEngine

  static async create(): Promise<LuaRuntime> {
    const rt = new LuaRuntime()
    const factory = new LuaFactory()
    rt.lua = await factory.createEngine()
    rt.registerDawApi()
    return rt
  }

  private registerDawApi() {
    // 暴露 DAW API 给 Lua 脚本
    this.lua.global.set('daw', {
      steps: (pitches: number[], opts?: StepOpts) => new LuaPattern('steps', pitches, opts),
      note:  (pitch: number, vel = 100, dur = 1.0) => ({ pitch, vel, dur }),
      rest:  () => ({ kind: 'rest' }),
      seq:   (...patterns: LuaPattern[]) => new LuaPattern('seq', patterns),
    })
  }

  async eval(source: string): Promise<LiveIR> {
    try {
      const result = await this.lua.doString(source)
      return luaResultToLiveIR(result)
    } catch (e) {
      throw new ScriptError('lua', String(e))
    }
  }

  async hotReload(source: string) { await this.eval(source) }

  dispose() { this.lua.global.close() }
}
```

---

### Python Runtime（Pyodide Web Worker）

**Worker 文件（编译产物，不在 Renderer 主线程中）：**

```typescript
// packages/livecoding/src/runtime/python-worker.ts
// 此文件以 Worker 方式运行

import { loadPyodide, PyodideInterface } from 'pyodide'

let pyodide: PyodideInterface | null = null

// 在 Worker 内注册 DAW API（Python 侧）
const DAW_API_PY = `
import json

class _Pattern:
    def __init__(self, kind, data):
        self.kind = kind
        self.data = data
    def to_dict(self):
        return {"kind": self.kind, "data": self.data}

class daw:
    @staticmethod
    def steps(pitches, vel=None, dur=None):
        return _Pattern("steps", {"pitches": pitches, "vel": vel, "dur": dur})

    @staticmethod
    def note(pitch, vel=100, dur=1.0):
        return {"kind": "note", "pitch": pitch, "vel": vel, "dur": dur}

    @staticmethod
    def rest():
        return {"kind": "rest"}
`

self.onmessage = async (e: MessageEvent) => {
  const { id, type, source } = e.data

  if (type === 'init') {
    pyodide = await loadPyodide({ indexURL: 'https://cdn.jsdelivr.net/pyodide/v0.27.0/full/' })
    await pyodide.runPythonAsync(DAW_API_PY)
    self.postMessage({ id, type: 'ready' })
    return
  }

  if (type === 'eval' && pyodide) {
    try {
      // 每次 eval 在独立 namespace 中运行，防止全局污染
      const ns = pyodide.globals.get('dict')()
      // 注入 daw 模块
      pyodide.globals.get('exec')(DAW_API_PY, ns)
      await pyodide.runPythonAsync(source, { globals: ns })
      // 取出脚本暴露的 $name: pattern 结果
      const result = ns.toJs({ dict_converter: Object.fromEntries })
      self.postMessage({ id, type: 'result', result: pythonResultToLiveIR(result) })
    } catch (err) {
      self.postMessage({ id, type: 'error', message: String(err) })
    }
  }
}
```

**主线程侧的 Proxy：**

```typescript
// packages/livecoding/src/runtime/python-runtime.ts
export class PythonRuntime implements ScriptRuntime {
  readonly language = 'python' as const
  private worker: Worker
  private pendingCalls = new Map<number, { resolve: Function; reject: Function }>()
  private seq = 0

  static async create(): Promise<PythonRuntime> {
    const rt = new PythonRuntime()
    rt.worker = new Worker(new URL('./python-worker.ts', import.meta.url), { type: 'module' })
    await rt.call('init', {})   // 等待 Pyodide 加载完成
    return rt
  }

  private call(type: string, payload: object): Promise<unknown> {
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      this.pendingCalls.set(id, { resolve, reject })
      this.worker.postMessage({ id, type, ...payload })
    })
  }

  constructor() {
    // 单独 new 不可用，必须用 static create()
    this.worker = null!
    this.worker?.addEventListener('message', (e) => {
      const { id, type, result, message } = e.data
      const pending = this.pendingCalls.get(id)
      if (!pending) return
      this.pendingCalls.delete(id)
      type === 'error' ? pending.reject(new ScriptError('python', message))
                       : pending.resolve(result)
    })
  }

  async eval(source: string): Promise<LiveIR> {
    return this.call('eval', { source }) as Promise<LiveIR>
  }

  async hotReload(source: string) { await this.eval(source) }

  dispose() { this.worker.terminate() }
}
```

---

### Monaco 语言支持

每种语言注册独立的 Monaco 语言服务：

```typescript
// packages/livecoding/src/monaco-extension/language-support.ts

// Lua：使用 monaco-editor-lua（社区包）
monaco.languages.register({ id: 'daw-lua' })
monaco.languages.setMonarchTokensProvider('daw-lua', luaTokensProvider)
monaco.languages.registerCompletionItemProvider('daw-lua', dawLuaCompletionProvider)

// Python：monaco 内置 python 语言支持，追加 daw.* 的 IntelliSense
monaco.languages.registerCompletionItemProvider('python', dawPythonCompletionProvider)
```

---

### 双向同步适用性

Python 和 Lua 脚本的双向同步规则与 DAW-DSL 相同：

| 写法 | 同步模式 |
|------|---------|
| `daw.steps([36, nil, 38, nil])` | `structured`，可双向同步 |
| `for i in range(16): ...` 动态生成 | `opaque`，只读预览 |

系统在执行前静态分析脚本（简单 AST 扫描），判断是否只使用 `daw.steps()` / `daw.note()` 等声明式 API。若是，则进入 `structured` 模式。

---

### 安全考量

| 风险 | 缓解措施 |
|------|---------|
| Python 无限循环冻结 Worker | Worker 超时（`setTimeout 5s → worker.terminate()`），UI 弹出提示 |
| Lua 访问文件系统 | wasmoon WASM 沙箱，无 `io` 标准库默认注入 |
| Python 恶意代码 | Pyodide WASM 沙箱，无法调用原生 FFI；`open()`/`os` 可在沙箱限制 |
| 脚本消耗大量内存 | Worker 内存上限由 Electron 的 V8 flag 控制（`--max-old-space-size`） |

---

## 变量绑定（代码变量 → Parameter）

```typescript
// packages/livecoding/src/binding/variable-binding.ts

interface VariableBinding {
  id: string
  fragmentId: FragmentId
  variableName: string            // 代码中的变量名，如 'filterFreq'
  targetDeviceId: DeviceId
  targetParameterId: ParameterId
  mappingMin: number              // 代码值的预期最小值
  mappingMax: number              // 代码值的预期最大值
}

// 运行时：每个 buffer 由 CycleScheduler 计算变量当前值
// → 写入 engine-api 的 setParameter()
// → Rust AtomicF32 slot → RT 线程读取
```

变量绑定在 Inspector 面板通过拖拽操作创建（将 Monaco 中高亮的变量名拖到 Parameter 旋钮上）。
