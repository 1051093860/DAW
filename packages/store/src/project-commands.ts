import type {
  EnvelopeFragmentEntry,
  Fragment,
  FragmentKind,
  Note,
  NoteId,
  Pattern,
  PatternId,
  PianoRollFragmentEntry,
  StrudelLiveCodingEntry,
  Track,
} from '@daw/project-model'
import { ops } from '@daw/project-model'
import { useProjectStore } from './project-store'
import { newId, type FragmentEntryId, type FragmentId, type TrackId } from '@daw/shared-types'

export type ProjectCommand =
  | {
      type: 'add-note'
      patternId: PatternId
      note: Note
    }
  | {
      type: 'delete-note'
      patternId: PatternId
      note: Note
    }
  | {
      type: 'move-note'
      patternId: PatternId
      noteId: NoteId
      startBeat: number
      pitch: number
      previousStartBeat: number
      previousPitch: number
    }
  | {
      type: 'resize-note'
      patternId: PatternId
      noteId: NoteId
      durationBeats: number
      previousDurationBeats: number
    }

export function dispatchProjectCommand(command: ProjectCommand) {
  const store = useProjectStore.getState()

  switch (command.type) {
    case 'add-note':
      store.dispatch({
        op: ops.addNote(command.patternId, command.note),
        inverse: ops.removeNote(command.patternId, command.note.id),
        desc: 'Add Note',
      })
      return

    case 'delete-note':
      store.dispatch({
        op: ops.removeNote(command.patternId, command.note.id),
        inverse: ops.addNote(command.patternId, command.note),
        desc: 'Delete Note',
      })
      return

    case 'move-note':
      store.dispatch({
        op: ops.updateNote(command.patternId, command.noteId, {
          startBeat: command.startBeat,
          pitch: command.pitch,
        }),
        inverse: ops.updateNote(command.patternId, command.noteId, {
          startBeat: command.previousStartBeat,
          pitch: command.previousPitch,
        }),
        desc: 'Move Note',
      })
      return

    case 'resize-note':
      store.dispatch({
        op: ops.updateNote(command.patternId, command.noteId, {
          durationBeats: command.durationBeats,
        }),
        inverse: ops.updateNote(command.patternId, command.noteId, {
          durationBeats: command.previousDurationBeats,
        }),
        desc: 'Resize Note',
      })
      return
  }
}

const TRACK_COLORS = ['#4a7c9e', '#8f5ea7', '#3d8a63', '#b57a3f', '#a84f63', '#5b73b7']
const FRAGMENT_COLORS = ['#4a7c9e', '#3d8a63', '#8f5ea7', '#b57a3f', '#a84f63', '#5b73b7']

export function createTrack() {
  const store = useProjectStore.getState()
  const track = buildTrack(store.project.tracks)

  store.dispatch({
    op: ops.addTrack(track),
    inverse: ops.removeTrack(track.id),
    desc: 'Add Track',
  })

  return track
}

export function createFragment(kind: FragmentKind) {
  const store = useProjectStore.getState()
  const { fragment, patterns } = buildFragment({ kind }, store.project.fragments.length + 1, store.project.instruments)

  store.dispatch({
    op: (draft) => {
      for (const pattern of patterns) {
        ops.addPattern(pattern)(draft)
      }
      ops.addFragment(fragment)(draft)
    },
    inverse: (draft) => {
      ops.removeFragment(fragment.id)(draft)
      for (const pattern of patterns) {
        ops.removePattern(pattern.id)(draft)
      }
    },
    desc: 'Add Fragment',
  })

  return fragment
}

export function createFragmentWithOptions(options: { kind: FragmentKind; name?: string; lengthBeats?: number }) {
  const store = useProjectStore.getState()
  const { fragment, patterns } = buildFragment(options, store.project.fragments.length + 1, store.project.instruments)

  store.dispatch({
    op: (draft) => {
      for (const pattern of patterns) {
        ops.addPattern(pattern)(draft)
      }
      ops.addFragment(fragment)(draft)
    },
    inverse: (draft) => {
      ops.removeFragment(fragment.id)(draft)
      for (const pattern of patterns) {
        ops.removePattern(pattern.id)(draft)
      }
    },
    desc: 'Add Fragment',
  })

  return fragment
}

export function duplicateFragment(fragmentId: Fragment['id']) {
  const store = useProjectStore.getState()
  const source = store.project.fragments.find((fragment) => fragment.id === fragmentId)
  if (!source) {
    return null
  }

  const patternMap = new Map<PatternId, Pattern>()
  const clonedEntries = source.entries.map((entry) => {
    if (entry.type === 'piano-roll') {
      const sourcePattern = store.project.patterns.find((pattern) => pattern.id === entry.patternId)
      const clonedPattern: Pattern = sourcePattern
        ? {
            id: newId<PatternId>(),
            name: `${sourcePattern.name} Copy`,
            durationBeats: sourcePattern.durationBeats,
            notes: sourcePattern.notes.map((note) => ({ ...note, id: newId<NoteId>() })),
          }
        : {
            id: newId<PatternId>(),
            name: `${source.name} · ${entry.name}`,
            durationBeats: source.lengthBeats,
            notes: [],
          }
      patternMap.set(clonedPattern.id, clonedPattern)

      return {
        ...entry,
        id: newId<FragmentEntryId>(),
        patternId: clonedPattern.id,
      } satisfies PianoRollFragmentEntry
    }

    if (entry.type === 'strudel-livecoding') {
      return {
        ...entry,
        id: newId<FragmentEntryId>(),
        name: `${entry.name} Copy`,
      } satisfies StrudelLiveCodingEntry
    }

    return {
      ...entry,
      id: newId<FragmentEntryId>(),
      name: `${entry.name} Copy`,
      points: entry.points.map((point) => ({ ...point })),
    } satisfies EnvelopeFragmentEntry
  })

  const clone: Fragment = {
    ...source,
    id: newId<FragmentId>(),
    name: `${source.name} Copy`,
    entries: clonedEntries,
  }
  const patterns = Array.from(patternMap.values())

  store.dispatch({
    op: (draft) => {
      for (const pattern of patterns) {
        ops.addPattern(pattern)(draft)
      }
      ops.addFragment(clone)(draft)
    },
    inverse: (draft) => {
      ops.removeFragment(clone.id)(draft)
      for (const pattern of patterns) {
        ops.removePattern(pattern.id)(draft)
      }
    },
    desc: 'Duplicate Fragment',
  })

  return clone
}

export function deleteFragment(fragmentId: Fragment['id']) {
  const store = useProjectStore.getState()
  const source = store.project.fragments.find((fragment) => fragment.id === fragmentId)
  if (!source) {
    return false
  }

  const sourcePatterns = source.entries
    .filter((entry): entry is PianoRollFragmentEntry => entry.type === 'piano-roll')
    .map((entry) => store.project.patterns.find((pattern) => pattern.id === entry.patternId))
    .filter((pattern): pattern is Pattern => Boolean(pattern))
  const removedPlacements = store.project.tracks.flatMap((track) =>
    track.placements
      .filter((placement) => placement.fragmentId === fragmentId)
      .map((placement) => ({ trackId: track.id, placement }))
  )

  store.dispatch({
    op: (draft) => {
      ops.removeFragment(fragmentId)(draft)
      for (const pattern of sourcePatterns) {
        ops.removePattern(pattern.id)(draft)
      }
    },
    inverse: (draft) => {
      for (const pattern of sourcePatterns) {
        ops.addPattern(pattern)(draft)
      }
      ops.addFragment(source)(draft)
      for (const { trackId, placement } of removedPlacements) {
        ops.addPlacement(trackId, placement)(draft)
      }
    },
    desc: 'Delete Fragment',
  })

  return true
}

function buildTrack(existingTracks: Track[]): Track {
  const nextIndex = existingTracks.length + 1
  return {
    id: newId<TrackId>(),
    name: `Track ${nextIndex}`,
    color: TRACK_COLORS[(nextIndex - 1) % TRACK_COLORS.length]!,
    height: 80,
    isMuted: false,
    isSolo: false,
    placements: [],
  }
}

function buildFragment(
  options: { kind: FragmentKind; name?: string; lengthBeats?: number },
  nextIndex: number,
  instruments: Array<{ id: string; name: string }>
) {
  const { kind } = options
  const base = {
    id: newId<FragmentId>(),
    kind,
    name: options.name?.trim() || `${kind === 'piano-roll-bank' ? 'Bank' : kind === 'strudel-livecoding' ? 'Strudel' : 'Curve'} ${nextIndex}`,
    color: FRAGMENT_COLORS[(nextIndex - 1) % FRAGMENT_COLORS.length]!,
    lengthBeats: Math.max(1, options.lengthBeats ?? 8),
  }

  if (kind === 'piano-roll-bank') {
    const patterns: Pattern[] = instruments.map((instrument) => ({
      id: newId<PatternId>(),
      name: `${base.name} · ${instrument.name}`,
      durationBeats: base.lengthBeats,
      notes: [],
    }))

    const fragment: Fragment = {
      ...base,
      entries: instruments.map((instrument, index) => ({
        id: newId<FragmentEntryId>(),
        type: 'piano-roll' as const,
        name: instrument.name,
        patternId: patterns[index]!.id,
        instrumentId: instrument.id as never,
      })),
    }

    return { fragment, patterns }
  }

  if (kind === 'strudel-livecoding') {
    return {
      fragment: {
        ...base,
        entries: [
          {
            id: newId<FragmentEntryId>(),
            type: 'strudel-livecoding' as const,
            name: `${base.name} Code`,
            code: 'note("c4 e4 g4").slow(2)',
          },
        ],
      } satisfies Fragment,
      patterns: [],
    }
  }

  return {
    fragment: {
      ...base,
      entries: [
        {
          id: newId<FragmentEntryId>(),
          type: 'envelope' as const,
          name: `${base.name} Envelope`,
          targetInstrumentId: instruments[0]?.id as never ?? null,
          target: { type: 'mixer-volume-db' as const },
          points: [
            { x: 0, y: 0.08 },
            { x: 0.24, y: 0.92 },
            { x: 0.56, y: 0.44 },
            { x: 1, y: 0.12 },
          ],
        },
      ],
    } satisfies Fragment,
    patterns: [],
  }
}
