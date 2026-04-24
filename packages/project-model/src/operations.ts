import { produce, type Draft } from 'immer'
import type {
  Project,
  Track,
  Clip,
  Fragment,
  FragmentEntry,
  Instrument,
  Pattern,
  Note,
  TrackId,
  ClipId,
  PatternId,
  NoteId,
  FragmentId,
  FragmentEntryId,
  InstrumentId,
  AudioSettings,
  MidiIOSettings,
  RuntimeBridgeConfig,
} from './entities'
import { newId } from '@daw/shared-types'

export type ProjectOp = (draft: Draft<Project>) => void

// Track operations
export const ops = {
  // --- Track ---
  addTrack: (track: Track): ProjectOp => 
    (d) => { d.tracks.push(track) },
  
  removeTrack: (id: TrackId): ProjectOp => 
    (d) => { d.tracks = d.tracks.filter((t) => t.id !== id) },
  
  updateTrack: (id: TrackId, patch: Partial<Track>): ProjectOp =>
    (d) => {
      const track = d.tracks.find((t) => t.id === id)
      if (track) Object.assign(track, patch)
    },

  // --- Fragment placement ---
  addPlacement: (trackId: TrackId, clip: Clip): ProjectOp =>
    (d) => {
      const track = d.tracks.find((t) => t.id === trackId)
      if (track) track.placements.push(clip)
    },
  
  removePlacement: (trackId: TrackId, clipId: ClipId): ProjectOp =>
    (d) => {
      const track = d.tracks.find((t) => t.id === trackId)
      if (track) track.placements = track.placements.filter((c) => c.id !== clipId)
    },
  
  updatePlacement: (trackId: TrackId, clipId: ClipId, patch: Partial<Clip>): ProjectOp =>
    (d) => {
      const track = d.tracks.find((t) => t.id === trackId)
      if (!track) return
      const clip = track.placements.find((c) => c.id === clipId)
      if (clip) Object.assign(clip, patch)
    },

  addClip: (trackId: TrackId, clip: Clip): ProjectOp => ops.addPlacement(trackId, clip),
  removeClip: (trackId: TrackId, clipId: ClipId): ProjectOp => ops.removePlacement(trackId, clipId),
  updateClip: (trackId: TrackId, clipId: ClipId, patch: Partial<Clip>): ProjectOp => ops.updatePlacement(trackId, clipId, patch),

  // --- Fragments ---
  addFragment: (fragment: Fragment): ProjectOp =>
    (d) => { d.fragments.push(fragment) },

  removeFragment: (id: FragmentId): ProjectOp =>
    (d) => {
      d.fragments = d.fragments.filter((fragment) => fragment.id !== id)
      d.tracks.forEach((track) => {
        track.placements = track.placements.filter((placement) => placement.fragmentId !== id)
      })
    },

  updateFragment: (id: FragmentId, patch: Partial<Fragment>): ProjectOp =>
    (d) => {
      const fragment = d.fragments.find((candidate) => candidate.id === id)
      if (fragment) {
        Object.assign(fragment, patch)
        if (fragment.kind === 'piano-roll-bank') {
          syncPianoRollBankFragment(fragment, d.instruments, d.patterns)
        }
      }
    },

  moveFragment: (id: FragmentId, toIndex: number): ProjectOp =>
    (d) => {
      const fromIndex = d.fragments.findIndex((candidate) => candidate.id === id)
      if (fromIndex < 0) {
        return
      }

      const boundedIndex = Math.max(0, Math.min(toIndex, d.fragments.length - 1))
      if (boundedIndex === fromIndex) {
        return
      }

      const [fragment] = d.fragments.splice(fromIndex, 1)
      if (!fragment) {
        return
      }

      d.fragments.splice(boundedIndex, 0, fragment)
    },

  addFragmentEntry: (fragmentId: FragmentId, entry: FragmentEntry): ProjectOp =>
    (d) => {
      const fragment = d.fragments.find((candidate) => candidate.id === fragmentId)
      if (fragment) fragment.entries.push(entry)
    },

  updateFragmentEntry: (fragmentId: FragmentId, entryId: FragmentEntryId, patch: Partial<FragmentEntry>): ProjectOp =>
    (d) => {
      const fragment = d.fragments.find((candidate) => candidate.id === fragmentId)
      const entry = fragment?.entries.find((candidate) => candidate.id === entryId)
      if (entry) Object.assign(entry, patch)
    },

  removeFragmentEntry: (fragmentId: FragmentId, entryId: FragmentEntryId): ProjectOp =>
    (d) => {
      const fragment = d.fragments.find((candidate) => candidate.id === fragmentId)
      if (fragment) {
        fragment.entries = fragment.entries.filter((entry) => entry.id !== entryId)
      }
    },

  // --- Instruments ---
  addInstrument: (instrument: Instrument): ProjectOp =>
    (d) => {
      d.instruments.push(instrument)
      d.fragments.forEach((fragment) => {
        if (fragment.kind === 'piano-roll-bank') {
          syncPianoRollBankFragment(fragment, d.instruments, d.patterns)
        }
      })
    },

  updateInstrument: (id: InstrumentId, patch: Partial<Instrument>): ProjectOp =>
    (d) => {
      const instrument = d.instruments.find((candidate) => candidate.id === id)
      if (instrument) Object.assign(instrument, patch)
    },

  removeInstrument: (id: InstrumentId): ProjectOp =>
    (d) => {
      d.instruments = d.instruments.filter((instrument) => instrument.id !== id)
      d.fragments.forEach((fragment) => {
        if (fragment.kind === 'piano-roll-bank') {
          const removedPatternIds = fragment.entries
            .filter((entry): entry is Extract<FragmentEntry, { type: 'piano-roll' }> => entry.type === 'piano-roll' && entry.instrumentId === id)
            .map((entry) => entry.patternId)
          fragment.entries = fragment.entries.filter((entry) => !(entry.type === 'piano-roll' && entry.instrumentId === id))
          d.patterns = d.patterns.filter((pattern) => !removedPatternIds.includes(pattern.id))
          syncPianoRollBankFragment(fragment, d.instruments, d.patterns)
          return
        }

        fragment.entries = fragment.entries.map((entry) => {
          if (entry.type === 'envelope' && entry.targetInstrumentId === id) {
            return { ...entry, targetInstrumentId: null }
          }

          return entry
        })
      })
      d.runtimeBridge.visualizationSubscriptions = d.runtimeBridge.visualizationSubscriptions.map((subscription) =>
        subscription.instrumentId === id ? { ...subscription, instrumentId: null } : subscription
      )
    },

  // --- Pattern ---
  addPattern: (pattern: Pattern): ProjectOp =>
    (d) => { d.patterns.push(pattern) },
  
  removePattern: (id: PatternId): ProjectOp =>
    (d) => { d.patterns = d.patterns.filter((p) => p.id !== id) },
  
  updatePattern: (id: PatternId, patch: Partial<Pattern>): ProjectOp =>
    (d) => {
      const pattern = d.patterns.find((p) => p.id === id)
      if (pattern) Object.assign(pattern, patch)
    },

  // --- Note ---
  addNote: (patternId: PatternId, note: Note): ProjectOp =>
    (d) => {
      const pattern = d.patterns.find((p) => p.id === patternId)
      if (pattern) pattern.notes.push(note)
    },
  
  removeNote: (patternId: PatternId, noteId: NoteId): ProjectOp =>
    (d) => {
      const pattern = d.patterns.find((p) => p.id === patternId)
      if (pattern) pattern.notes = pattern.notes.filter((n) => n.id !== noteId)
    },
  
  updateNote: (patternId: PatternId, noteId: NoteId, patch: Partial<Note>): ProjectOp =>
    (d) => {
      const pattern = d.patterns.find((p) => p.id === patternId)
      if (!pattern) return
      const note = pattern.notes.find((n) => n.id === noteId)
      if (note) Object.assign(note, patch)
    },

  // --- Project metadata ---
  updateProjectMetadata: (patch: Partial<Pick<Project, 'name' | 'bpm' | 'timeSignature' | 'sampleRate'>>): ProjectOp =>
    (d) => { Object.assign(d, patch) },

  updateAudioSettings: (patch: Partial<AudioSettings>): ProjectOp =>
    (d) => { Object.assign(d.audioSettings, patch) },

  updateMidiSettings: (patch: Partial<MidiIOSettings>): ProjectOp =>
    (d) => { Object.assign(d.midiSettings, patch) },

  updateRuntimeBridge: (patch: Partial<RuntimeBridgeConfig>): ProjectOp =>
    (d) => { Object.assign(d.runtimeBridge, patch) },
}

export function applyOp(project: Project, op: ProjectOp): Project {
  return produce(project, op)
}

function syncPianoRollBankFragment(fragment: Fragment, instruments: Instrument[], patterns: Pattern[]) {
  if (fragment.kind !== 'piano-roll-bank') {
    return
  }

  const entriesByInstrument = new Map(fragment.entries.filter((entry) => entry.type === 'piano-roll').map((entry) => [entry.instrumentId, entry]))
  const syncedEntries = instruments.map((instrument) => {
    const existing = entriesByInstrument.get(instrument.id)
    if (existing) {
      return existing
    }

    const pattern: Pattern = {
      id: newId<PatternId>(),
      name: `${fragment.name} · ${instrument.name}`,
      durationBeats: fragment.lengthBeats,
      notes: [],
    }
    patterns.push(pattern)

    return {
      id: newId<FragmentEntryId>(),
      type: 'piano-roll' as const,
      name: instrument.name,
      patternId: pattern.id,
      instrumentId: instrument.id,
    }
  })

  fragment.entries = syncedEntries
}
