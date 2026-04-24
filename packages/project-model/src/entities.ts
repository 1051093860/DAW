import type { ProjectId, TrackId, ClipId, PatternId, NoteId, FragmentId, FragmentEntryId, InstrumentId } from '@daw/shared-types'

export type { ProjectId, TrackId, ClipId, PatternId, NoteId, FragmentId, FragmentEntryId, InstrumentId }

export interface Project {
  schemaVersion: 2
  id: ProjectId
  name: string
  bpm: number
  timeSignature: [number, number]  // e.g. [4, 4]
  sampleRate: 44100 | 48000
  tracks: Track[]
  fragments: Fragment[]
  patterns: Pattern[]
  instruments: Instrument[]
  mixGraph: MixGraph
  audioSettings: AudioSettings
  midiSettings: MidiIOSettings
  runtimeBridge: RuntimeBridgeConfig
}

export interface Track {
  id: TrackId
  name: string
  color: string        // '#rrggbb'
  height: number       // px, default 80
  isMuted: boolean
  isSolo: boolean
  placements: FragmentPlacement[]
}

export interface FragmentPlacement {
  id: ClipId
  fragmentId: FragmentId
  startBeat: number
  durationBeats: number
  isMuted: boolean
}

export type Clip = FragmentPlacement

export interface Fragment {
  kind: FragmentKind
  id: FragmentId
  name: string
  color: string
  lengthBeats: number
  entries: FragmentEntry[]
}

export type FragmentKind = 'piano-roll-bank' | 'strudel-livecoding' | 'envelope'

export type FragmentEntry = PianoRollFragmentEntry | StrudelLiveCodingEntry | EnvelopeFragmentEntry

export interface SamplerInstrumentConfig {
  soundFontPath: string | null
  bank: number
  preset: number
  gainDb: number
}

export interface InstrumentMixerState {
  volumeDb: number
  pan: number
  isMuted: boolean
  outputBusId: string | null
}

export interface MixBus {
  id: string
  name: string
  mixer: InstrumentMixerState
}

export interface MixGraph {
  buses: MixBus[]
}

export type PluginFormat = 'vst2' | 'vst3'

export function inferPluginFormatFromPath(pluginPath: string | null | undefined): PluginFormat | null {
  if (!pluginPath) {
    return null
  }

  if (/\.vst3$/i.test(pluginPath)) {
    return 'vst3'
  }

  if (/\.dll$/i.test(pluginPath)) {
    return 'vst2'
  }

  return null
}

export function createDefaultSamplerInstrumentConfig(): SamplerInstrumentConfig {
  return {
    soundFontPath: null,
    bank: 0,
    preset: 0,
    gainDb: -6,
  }
}

export function createDefaultInstrumentMixerState(): InstrumentMixerState {
  return {
    volumeDb: 0,
    pan: 0,
    isMuted: false,
    outputBusId: null,
  }
}

export function createDefaultMixGraph(): MixGraph {
  return {
    buses: [],
  }
}

export interface PianoRollFragmentEntry {
  id: FragmentEntryId
  type: 'piano-roll'
  name: string
  patternId: PatternId
  instrumentId: InstrumentId | null
}

export interface StrudelLiveCodingEntry {
  id: FragmentEntryId
  type: 'strudel-livecoding'
  name: string
  code: string
}

export interface EnvelopeFragmentEntry {
  id: FragmentEntryId
  type: 'envelope'
  name: string
  targetInstrumentId: InstrumentId | null
  target: EnvelopeTarget
  points: EnvelopePoint[]
}

export interface EnvelopePoint {
  x: number
  y: number
}

export type EnvelopeTarget =
  | { type: 'mixer-volume-db' }
  | { type: 'mixer-pan' }
  | { type: 'vst3-param'; parameterId: string }

export interface Instrument {
  id: InstrumentId
  name: string
  kind: 'sampler' | 'vst'
  uiHost: 'electron' | 'native'
  mixer?: InstrumentMixerState
  sampler?: SamplerInstrumentConfig | null
  pluginPath?: string
  pluginFormat?: PluginFormat | null
  pluginStorage?: string | null
}

export interface AudioSettings {
  sampleRate: 44100 | 48000
  bufferSize: 128 | 256 | 512 | 1024
}

export interface MidiIOSettings {
  inputDevice: string | null
  outputDevice: string | null
  clockInput: string | null
  clockOutput: string | null
}

export interface RuntimeBridgeConfig {
  controlPlane: 'config-and-control-only'
  visualizationSubscriptions: VisualizationSubscription[]
}

export interface VisualizationSubscription {
  id: string
  source: 'instrument-waveform' | 'instrument-spectrum'
  instrumentId: InstrumentId | null
  downsampleFactor: number
  fftSize?: number
}

export interface Pattern {
  id: PatternId
  name: string
  durationBeats: number
  notes: Note[]
}

export interface Note {
  id: NoteId
  startBeat: number    // relative to Pattern start
  durationBeats: number
  pitch: number        // 0-127
  velocity: number     // 0-127
}
