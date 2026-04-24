# Runtime Bridge Boundary

## Principle

Electron and Node.js stay on the control plane.

- Project configuration, fragment definitions, instrument assignments, transport state, note events, MIDI routing, and visualization subscription requests are sent from the renderer/preload side to Rust.
- Rust owns DSP, voice allocation, plugin hosting, sampler playback, and heavy visualization preprocessing.

## Command Flow

- Renderer updates project state.
- Preload/main forward only the normalized configuration and control stream to Rust.
- Rust interprets piano-roll note entries, Strudel/livecoding entries, envelope entries, instrument graphs, and transport commands.

## Visualization Flow

Rust publishes pre-filtered visualization streams back to Node/Electron based on explicit subscriptions.

- A subscription may request waveform or spectrum data.
- A subscription may target all instruments or a single instrument.
- A subscription may specify preprocessing such as aggressive downsampling, channel reduction, or FFT size.

This keeps large audio buffers and analysis work out of the renderer while still allowing responsive UI meters, scopes, and spectral views.

## UI Ownership

- Built-in sampler UI: Electron-rendered front-end, Rust-backed engine state.
- VST audio processing and plugin editor hosting: Rust side.
- Piano roll, Strudel code editor, envelope editor, fragment browser, and arrangement UI: Electron side.

## Current Implementation Direction

- Arrangement tracks place fragment references, not duplicated source data.
- Fragment entries describe musical signal sources or modulators.
- Rust should receive resolved fragment/instrument configuration plus control events, not renderer-specific view state.