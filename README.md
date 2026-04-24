# DAW Host - MVP1

Desktop music creation host built with Electron, React, TypeScript, PixiJS, and Rust.

## Features (MVP1)

- ✅ Project save/load (JSON format)
- ✅ Arrangement editor (PixiJS timeline)
  - Add/remove tracks
  - Place/move/resize clips
  - Grid and snap
  - Zoom and scroll
- ✅ Piano Roll editor (PixiJS)
  - Draw/move/resize MIDI notes
  - Keyboard lane
  - Velocity colors
- ✅ Transport controls (Play/Stop)
- ✅ Audio engine (Rust + CPAL/WASAPI)
  - Built-in sine wave synthesizer
  - Pattern scheduling
  - Real-time playback
- ✅ Undo/Redo system

## Tech Stack

- **Frontend**: Electron 36 + React 19 + TypeScript 5.7
- **Timeline rendering**: PixiJS 8 (WebGL)
- **State management**: Zustand 5 + Immer 10
- **Audio engine**: Rust (CPAL 0.15 + napi-rs 2)
- **Build system**: pnpm workspaces + Turborepo

## Prerequisites

- Node.js >= 20
- pnpm >= 9
- Rust >= 1.70 (with `cargo`)
- Windows (primary target OS for MVP1)

## Setup

1. **Install dependencies**

```powershell
pnpm install
```

2. **Build Rust audio engine**

```powershell
cd native/audio-engine
cargo build --release
pnpm run build
cd ../..
```

3. **Build all packages**

```powershell
pnpm build
```

## Development

Run the Electron app in development mode:

```powershell
cd apps/desktop
pnpm dev
```

This will:
- Start Vite dev server for React
- Launch Electron with hot reload

## Project Structure

```
daw-host/
├── apps/
│   └── desktop/              # Electron + React app
│       ├── electron/         # Main process (main.ts, preload.ts)
│       └── src/              # Renderer process (React UI)
├── packages/
│   ├── shared-types/         # Branded ID types
│   ├── project-model/        # Entities + operations + serialization
│   ├── store/                # Zustand stores (project, UI, transport)
│   ├── timeline-editor/      # PixiJS Arrangement + Piano Roll
│   └── engine-api/           # Audio engine TypeScript wrapper + scheduler
├── native/
│   └── audio-engine/         # Rust audio engine (napi-rs addon)
└── docs/
    └── mvp1/                 # Design documents
```

## Usage

### Basic Workflow

1. **Create a clip**: Double-click an empty area in an arrangement track lane
2. **Edit notes**: Double-click a clip to open Piano Roll in a separate window
4. **Draw notes**: Use pencil tool (default) to add notes
5. **Play**: Press Space or click Play button
6. **Save project**: Ctrl+S or File → Save

### Keyboard Shortcuts

- `Space`: Play/Stop
- `Ctrl+Z`: Undo
- `Ctrl+Y`: Redo
- `Ctrl+S`: Save project
- `Ctrl+O`: Open project
- `Ctrl+N`: New project

### Arrangement Editor

- **Scroll**: Mouse wheel
- **Zoom**: Ctrl + Mouse wheel
- **Create clip**: Double-click an empty track lane
- **Move clip**: Drag clip
- **Resize clip**: Drag right edge

### Piano Roll

- **Add note**: Click on grid (pencil tool)
- **Move note**: Drag note
- **Resize note**: Drag right edge of note
- **Scroll**: Mouse wheel (vertical: pitch, horizontal: time)
- **Zoom**: Ctrl + Mouse wheel

## Architecture Notes

- **No blocking operations in RT audio thread**: All heap allocations and mutexes are avoided in `render_audio()`
- **Lock-free communication**: RT thread reads from atomic slots and lock-free channels
- **Pattern scheduling**: JavaScript-side scheduler feeds note events 50ms ahead
- **Undo/Redo**: Every operation generates both `op` and `inverse` for history tracking

## Known Limitations (MVP1)

- No track add/remove UI yet (demo track is created on startup)
- No automation/modulation
- No mixer routing (single output)
- No VST/plugin support
- No ASIO (WASAPI only)
- No loop playback
- No audio recording
- No livecoding features

## Legacy VST2 Bridge

Old 32-bit VST2 DLLs should not be loaded into the main 64-bit Electron host directly. This repository now includes a separate legacy bridge scaffold under `native/legacy-plugin-host`.

Build the intended legacy bridge target with:

```powershell
pnpm run build:legacy-bridge:x86
```

The desktop app looks for:

```text
native/legacy-plugin-host/target/i686-pc-windows-msvc/release/legacy-plugin-host.exe
```

That helper is the place where old x86 VST2 loading should live. The main Electron app remains x64.

> These features are planned for future MVPs. See `docs/mvp1/00-overview.md` for scope.

## Troubleshooting

### Rust build fails

Make sure you have:
1. Rust toolchain installed: `rustup --version`
2. Visual Studio Build Tools (Windows)

### Audio doesn't play

1. Check that WASAPI device is available (Windows Sound settings)
2. Check console for audio engine errors
3. Verify `audio-engine.node` is built in `native/audio-engine/`

### TypeScript errors

Run type check:
```powershell
pnpm tsc --noEmit
```

## License

MIT (or your preferred license)
