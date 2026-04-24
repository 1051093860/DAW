import { create } from 'zustand'
import { applyOp, createDefaultInstrumentMixerState, createDefaultMixGraph, createDefaultSamplerInstrumentConfig, type ProjectOp, type Project, type ProjectId, type Track, type Pattern, type Fragment, type Instrument } from '@daw/project-model'
import { newId, type TrackId, type PatternId, type NoteId, type FragmentId, type FragmentEntryId, type InstrumentId } from '@daw/shared-types'

interface HistoryEntry {
  op: ProjectOp
  inverse: ProjectOp
  desc: string
}

interface ProjectStore {
  project: Project
  history: HistoryEntry[]
  historyIndex: number  // -1 = initial state
  dispatch: (entry: HistoryEntry) => void
  undo: () => void
  redo: () => void
  loadProject: (p: Project) => void
}

function createDefaultProject(): Project {
  const samplerId = newId<InstrumentId>()
  const instruments: Instrument[] = [
    {
      id: samplerId,
      name: 'Internal Sampler',
      kind: 'sampler',
      uiHost: 'electron',
      mixer: createDefaultInstrumentMixerState(),
      sampler: createDefaultSamplerInstrumentConfig(),
    },
    {
      id: newId<InstrumentId>(),
      name: 'Imported VST Slot',
      kind: 'vst',
      uiHost: 'native',
      mixer: createDefaultInstrumentMixerState(),
      pluginPath: '',
      pluginFormat: null,
      pluginStorage: null,
    },
  ]

  const patternId = newId<PatternId>()
  const pattern: Pattern = {
    id: patternId,
    name: 'Glass Motif',
    durationBeats: 4,
    notes: [
      { id: newId<NoteId>(), startBeat: 0, durationBeats: 0.5, pitch: 60, velocity: 100 },
      { id: newId<NoteId>(), startBeat: 1, durationBeats: 0.5, pitch: 64, velocity: 90 },
      { id: newId<NoteId>(), startBeat: 2, durationBeats: 0.5, pitch: 67, velocity: 85 },
      { id: newId<NoteId>(), startBeat: 3, durationBeats: 0.5, pitch: 72, velocity: 95 },
    ],
  }

  const bassPatternId = newId<PatternId>()
  const bassPattern: Pattern = {
    id: bassPatternId,
    name: 'Bass Pulse',
    durationBeats: 8,
    notes: [
      { id: newId<NoteId>(), startBeat: 0, durationBeats: 1, pitch: 36, velocity: 108 },
      { id: newId<NoteId>(), startBeat: 2, durationBeats: 1, pitch: 36, velocity: 100 },
      { id: newId<NoteId>(), startBeat: 4, durationBeats: 1, pitch: 38, velocity: 96 },
      { id: newId<NoteId>(), startBeat: 6, durationBeats: 1, pitch: 36, velocity: 110 },
    ],
  }

  const fragments: Fragment[] = [
    {
      kind: 'piano-roll-bank',
      id: newId<FragmentId>(),
      name: 'Glass Motif',
      color: '#4a7c9e',
      lengthBeats: 4,
      entries: [
        {
          id: newId<FragmentEntryId>(),
          type: 'piano-roll',
          name: 'Internal Sampler',
          patternId,
          instrumentId: samplerId,
        },
        {
          id: newId<FragmentEntryId>(),
          type: 'piano-roll',
          name: 'Imported VST Slot',
          patternId: newId<PatternId>(),
          instrumentId: instruments[1]!.id,
        },
      ],
    },
    {
      kind: 'piano-roll-bank',
      id: newId<FragmentId>(),
      name: 'Bass Pulse',
      color: '#3d8a63',
      lengthBeats: 8,
      entries: [
        {
          id: newId<FragmentEntryId>(),
          type: 'piano-roll',
          name: 'Internal Sampler',
          patternId: bassPatternId,
          instrumentId: samplerId,
        },
        {
          id: newId<FragmentEntryId>(),
          type: 'piano-roll',
          name: 'Imported VST Slot',
          patternId: newId<PatternId>(),
          instrumentId: instruments[1]!.id,
        },
      ],
    },
    {
      kind: 'strudel-livecoding',
      id: newId<FragmentId>(),
      name: 'Atmos Wash',
      color: '#8f5ea7',
      lengthBeats: 8,
      entries: [
        {
          id: newId<FragmentEntryId>(),
          type: 'strudel-livecoding',
          name: 'Texture Code',
          code: 'note("[c4,e4,g4] [d4,f4,a4]").slow(4).room(0.7)',
        },
      ],
    },
    {
      kind: 'envelope',
      id: newId<FragmentId>(),
      name: 'Filter Sweep',
      color: '#b57a3f',
      lengthBeats: 8,
      entries: [
        {
          id: newId<FragmentEntryId>(),
          type: 'envelope',
          name: 'Filter Envelope',
          targetInstrumentId: samplerId,
          target: { type: 'mixer-volume-db' },
          points: [
            { x: 0, y: 0.05 },
            { x: 0.22, y: 0.92 },
            { x: 0.58, y: 0.42 },
            { x: 1, y: 0.12 },
          ],
        },
      ],
    },
  ]

  const vstPattern: Pattern = {
    id: (fragments[0]!.entries[1]! as Extract<Fragment['entries'][number], { type: 'piano-roll' }>).patternId,
    name: 'Glass Motif · Imported VST Slot',
    durationBeats: 4,
    notes: [],
  }

  const bassVstPattern: Pattern = {
    id: (fragments[1]!.entries[1]! as Extract<Fragment['entries'][number], { type: 'piano-roll' }>).patternId,
    name: 'Bass Pulse · Imported VST Slot',
    durationBeats: 8,
    notes: [],
  }

  const tracks: Track[] = ['Sketch', 'Harmony', 'FX'].map((name, index) => ({
    id: newId<TrackId>(),
    name,
    color: ['#4a7c9e', '#3d8a63', '#8f5ea7'][index]!,
    height: 80,
    isMuted: false,
    isSolo: false,
    placements: [],
  }))

  return {
    schemaVersion: 2,
    id: newId<ProjectId>(),
    name: 'Demo Project',
    bpm: 120,
    timeSignature: [4, 4],
    sampleRate: 48000,
    tracks,
    fragments,
    patterns: [pattern, bassPattern, vstPattern, bassVstPattern],
    instruments,
    mixGraph: createDefaultMixGraph(),
    audioSettings: {
      sampleRate: 48000,
      bufferSize: 256,
    },
    midiSettings: {
      inputDevice: 'All Inputs',
      outputDevice: 'Primary Output',
      clockInput: null,
      clockOutput: null,
    },
    runtimeBridge: {
      controlPlane: 'config-and-control-only',
      visualizationSubscriptions: [
        {
          id: newId<string>(),
          source: 'instrument-waveform',
          instrumentId: samplerId,
          downsampleFactor: 32,
        },
      ],
    },
  }
}

export const useProjectStore = create<ProjectStore>((set, get) => ({
  project: createDefaultProject(),
  history: [],
  historyIndex: -1,

  dispatch({ op, inverse, desc }: HistoryEntry) {
    const { project, history, historyIndex } = get()
    const next = applyOp(project, op)
    // Discard redo branch
    const trimmed = history.slice(0, historyIndex + 1)
    set({
      project: next,
      history: [...trimmed, { op, inverse, desc }],
      historyIndex: historyIndex + 1,
    })
  },

  undo() {
    const { project, history, historyIndex } = get()
    if (historyIndex < 0) return
    const entry = history[historyIndex]
    set({
      project: applyOp(project, entry.inverse),
      historyIndex: historyIndex - 1,
    })
  },

  redo() {
    const { project, history, historyIndex } = get()
    if (historyIndex >= history.length - 1) return
    const entry = history[historyIndex + 1]
    set({
      project: applyOp(project, entry.op),
      historyIndex: historyIndex + 1,
    })
  },

  loadProject: (p: Project) => set({ project: p, history: [], historyIndex: -1 }),
}))
