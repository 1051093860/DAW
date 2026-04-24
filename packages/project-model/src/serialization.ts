import { newId, type FragmentEntryId, type FragmentId, type InstrumentId } from '@daw/shared-types'
import { createDefaultInstrumentMixerState, createDefaultMixGraph, createDefaultSamplerInstrumentConfig, inferPluginFormatFromPath, type Clip, type Fragment, type Instrument, type Pattern, type Project, type Track } from './entities'

export function serializeProject(p: Project): string {
  return JSON.stringify(p, null, 2)
}

export function deserializeProject(raw: string): Project {
  const data = JSON.parse(raw)
  if (data.schemaVersion === 1) {
    return migrateSchemaV1ToV2(data)
  }

  if (!data.schemaVersion || data.schemaVersion !== 2) {
    throw new Error('Invalid or unsupported project file schema')
  }

  return normalizeProject(data as Project)
}

function migrateSchemaV1ToV2(data: {
  id: Project['id']
  name: string
  bpm: number
  timeSignature: [number, number]
  sampleRate: 44100 | 48000
  tracks: Array<Track & { clips: Clip[] }>
  patterns: Pattern[]
}) {
  const samplerInstrument: Instrument = {
    id: newId<InstrumentId>(),
    name: 'Migrated Sampler',
    kind: 'sampler',
    uiHost: 'electron',
    mixer: createDefaultInstrumentMixerState(),
    sampler: createDefaultSamplerInstrumentConfig(),
  }

  const patternToFragmentId = new Map<string, FragmentId>()
  const fragments: Fragment[] = data.patterns.map((pattern, index) => {
    const fragmentId = newId<FragmentId>()
    patternToFragmentId.set(pattern.id, fragmentId)

    return {
      kind: 'piano-roll-bank',
      id: fragmentId,
      name: pattern.name,
      color: ['#4a7c9e', '#8f5ea7', '#3d8a63', '#b57a3f'][index % 4]!,
      lengthBeats: pattern.durationBeats,
      entries: [
        {
          id: newId<FragmentEntryId>(),
          type: 'piano-roll',
          name: `${pattern.name} Notes`,
          patternId: pattern.id,
          instrumentId: samplerInstrument.id,
        },
      ],
    }
  })

  return {
    schemaVersion: 2 as const,
    id: data.id,
    name: data.name,
    bpm: data.bpm,
    timeSignature: data.timeSignature,
    sampleRate: data.sampleRate,
    tracks: data.tracks.map((track) => ({
      id: track.id,
      name: track.name,
      color: track.color,
      height: track.height,
      isMuted: track.isMuted,
      isSolo: track.isSolo,
      placements: (track.clips ?? []).map((clip) => ({
        id: clip.id,
        fragmentId: patternToFragmentId.get((clip as { patternId?: string }).patternId ?? '') ?? fragments[0]!.id,
        startBeat: clip.startBeat,
        durationBeats: clip.durationBeats,
        isMuted: clip.isMuted,
      })),
    })),
    fragments: fragments.map((fragment) => ({ ...fragment, kind: fragment.kind ?? inferFragmentKind(fragment.entries) })),
    patterns: data.patterns,
    instruments: [samplerInstrument],
    mixGraph: createDefaultMixGraph(),
    audioSettings: {
      sampleRate: data.sampleRate,
      bufferSize: 256,
    },
    midiSettings: {
      inputDevice: null,
      outputDevice: null,
      clockInput: null,
      clockOutput: null,
    },
    runtimeBridge: {
      controlPlane: 'config-and-control-only' as const,
      visualizationSubscriptions: [],
    },
  } satisfies Project
}

function normalizeProject(project: Project): Project {
  return {
    ...project,
    mixGraph: {
      ...createDefaultMixGraph(),
      ...(project.mixGraph ?? {}),
      buses: (project.mixGraph?.buses ?? []).map((bus) => ({
        ...bus,
        mixer: {
          ...createDefaultInstrumentMixerState(),
          ...(bus.mixer ?? {}),
        },
      })),
    },
    fragments: project.fragments.map((fragment) => ({
      ...fragment,
      entries: fragment.entries.map((entry) => {
        if (entry.type !== 'envelope') {
          return entry
        }

        return {
          ...entry,
          target: entry.target ?? { type: 'mixer-volume-db' as const },
        }
      }),
    })),
    instruments: project.instruments.map((instrument) => {
      if (instrument.kind !== 'sampler') {
        return {
          ...instrument,
          mixer: {
            ...createDefaultInstrumentMixerState(),
            ...(instrument.mixer ?? {}),
          },
          sampler: null,
          pluginFormat: instrument.pluginFormat ?? inferPluginFormatFromPath(instrument.pluginPath),
          pluginStorage: instrument.pluginStorage ?? null,
        }
      }

      return {
        ...instrument,
        mixer: {
          ...createDefaultInstrumentMixerState(),
          ...(instrument.mixer ?? {}),
        },
        sampler: {
          ...createDefaultSamplerInstrumentConfig(),
          ...(instrument.sampler ?? {}),
        },
      }
    }),
  }
}

function inferFragmentKind(entries: Fragment['entries']): Fragment['kind'] {
  const uniqueTypes = Array.from(new Set(entries.map((entry) => entry.type)))
  if (uniqueTypes.length === 1 && uniqueTypes[0] === 'strudel-livecoding') {
    return 'strudel-livecoding'
  }
  if (uniqueTypes.length === 1 && uniqueTypes[0] === 'envelope') {
    return 'envelope'
  }
  return 'piano-roll-bank'
}
