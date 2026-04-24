# Quick Start Guide

This guide will help you build and run the DAW Host MVP1 from scratch.

## Prerequisites Check

Before you begin, ensure you have:

- [x] Node.js 20+ installed: `node --version`
- [x] pnpm 9+ installed: `pnpm --version`
- [x] Rust toolchain: `rustc --version` and `cargo --version`
- [x] Windows OS (MVP1 targets Windows with WASAPI)
- [x] Visual Studio Build Tools (for native compilation)

## Step 1: Install Dependencies

From the project root:

```powershell
pnpm install
```

This will install all npm dependencies for all packages in the monorepo.

## Step 2: Build Rust Audio Engine

```powershell
cd native/audio-engine
cargo build --release
pnpm run build
cd ../..
```

This compiles the Rust code and generates the `audio-engine.node` addon that Electron will load.

**Expected output:**
- `native/audio-engine/target/release/audio_engine.dll`
- `native/audio-engine/audio-engine.win32-x64-msvc.node`

## Step 3: Build TypeScript Packages

From the project root:

```powershell
pnpm build
```

This uses Turborepo to build all TypeScript packages in dependency order:
1. `shared-types`
2. `project-model`
3. `store`
4. `timeline-editor`
5. `engine-api`
6. `desktop` (Electron app)

## Step 4: Run the Application

```powershell
cd apps/desktop
pnpm dev
```

This starts:
- Vite dev server for React (with HMR)
- Electron window

**You should see:**
- Dark-themed window with MenuBar, Toolbar, and 3-panel layout
- Demo track with 2 clips in the Arrangement view
- Transport controls (Play/Stop buttons)

## Step 5: Test Basic Features

### Play Audio

1. Click the **Play** button (▶) or press **Space**
2. You should hear a simple melody (C-E-G-C)
3. Watch the playhead move across the timeline

### Edit MIDI Notes

1. **Double-click** on any clip in the Arrangement view
2. Piano Roll opens
3. **Click** on the grid to add new notes
4. **Drag** notes to move them
5. **Drag** the right edge of a note to resize it

### Undo/Redo

1. Make any change (add/move a note)
2. Press **Ctrl+Z** to undo
3. Press **Ctrl+Y** to redo

### Save/Load Project

1. Press **Ctrl+S** or File → Save
2. Choose a location and save as `test.daw`
3. Press **Ctrl+O** or File → Open
4. Select the saved file to reload

## Troubleshooting

### Build Errors

If `pnpm install` fails:
- Clear cache: `pnpm store prune`
- Re-run: `pnpm install`

If Rust build fails:
- Ensure `cargo` is in PATH
- On Windows, install Visual Studio Build Tools
- Try: `rustup update`

### Audio Engine Not Loading

Check console (DevTools: F12) for errors:
- If "Cannot find module 'audio-engine'": Re-build the Rust engine (step 2)
- If "Failed to load audio engine": Check audio device is available

### No Sound

1. Check Windows audio device is working (play something in browser)
2. Check DAW is not muted in Windows Volume Mixer
3. Check console for WASAPI errors

### TypeScript Errors

Run type check:
```powershell
pnpm typecheck
```

Most errors will be from missing dependencies until step 1 is complete.

## Next Steps

Explore the docs:
- [Architecture](../docs/01-architecture.md): Overall system design
- [MVP1 Overview](../docs/mvp1/00-overview.md): What's in scope
- [Arrangement Editor](../docs/mvp1/03-arrangement.md): Timeline features
- [Piano Roll](../docs/mvp1/04-piano-roll.md): MIDI editor features
- [Rust Engine](../docs/mvp1/05-rust-engine.md): Audio internals

## Development Workflow

### Watch Mode (Recommended)

For active development:

```powershell
# Terminal 1: Watch TypeScript packages
pnpm --filter @daw/* build --watch

# Terminal 2: Run Electron
cd apps/desktop
pnpm dev
```

### Clean Build

To start fresh:

```powershell
pnpm clean
rm -rf node_modules
pnpm install
pnpm build
```

### Rebuild Rust Only

```powershell
cd native/audio-engine
cargo clean
cargo build --release
pnpm run build
```

## Known Issues (MVP1)

- ❌ No track add/remove UI (must edit code)
- ❌ No clip add UI (only demo clips exist)
- ❌ No pattern management UI
- ❌ Piano Roll doesn't open on first clip double-click (refresh needed)
- ❌ Playhead sync may drift slightly on long playback

These are acceptable for MVP1 and will be addressed in future iterations.

Enjoy building! 🎵
