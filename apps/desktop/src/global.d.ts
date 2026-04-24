export {}

declare global {
  interface Window {
    electron?: {
      onMenuAction: (cb: (channel: string) => void) => () => void
      openAuxWindow?: (mode: 'piano-roll' | 'fragment-entry' | 'instrument', refId: string) => Promise<boolean>
      saveProjectFile: (data: string) => Promise<boolean>
      openProjectFile: () => Promise<string | null>
      selectVstPluginFile?: () => Promise<string | null>
      selectSoundFontFile?: () => Promise<string | null>
      getBundledSoundFontPath?: () => Promise<string | null>
      getPathForFile?: (file: File) => string | null
      AudioEngine: {
        create: () => Promise<boolean>
        getStatus: () => Promise<{ available: boolean; error: string | null }>
        play: () => void
        stop: () => void
        getPlayheadSample: () => Promise<number>
        setParameter: (slot: number, value: number) => void
        configureSampler: (instrumentId: string, soundFontPath: string | null, bank: number, preset: number, gainDb: number) => Promise<{ ok: boolean; error: string | null }>
        configureVst3: (instrumentId: string, pluginPath: string | null, pluginStorage: string | null) => Promise<{ instrumentId: string; pluginPath: string | null; pluginFormat: string | null; pluginStorage: string | null; configured: boolean; valid: boolean; error: string | null }>
        getVst3State: (instrumentId: string) => Promise<{ instrumentId: string; pluginPath: string | null; pluginFormat: string | null; pluginStorage: string | null; configured: boolean; valid: boolean; error: string | null }>
        listVst3Parameters: (pluginPath: string) => Promise<Array<{ id: number; title: string; units: string; stepCount: number; defaultNormalizedValue: number; flags: number }>>
        applyRuntimeGraph: (plan: {
          nodes: Array<{ id: string; name: string; kind: string; inputs: string[]; outputs: string[] }>
          slots: Array<{ id: string; ownerNodeId: string; direction: string; signalType: string; channelLayout: string | null }>
          edges: Array<{ fromSlotId: string; toSlotId: string; signalType: string; gainDb: number | null; isEnabled: boolean | null }>
          instrumentLanes: Array<{ id: string; order: number; instrumentNodeId: string; noteInputSlotId: string; audioOutputSlotId: string }>
        }) => Promise<{ ok: boolean; error: string | null }>
        applySchedulerBatch: (batch: {
          noteEvents: Array<{ samplePos: number; laneId: string; pitch: number; vel: number; noteOn: boolean }>
          curveValueWrites: Array<{ targetId: string; parameter: string; value: number; samplePos?: number | null; rampDurationSamples?: number | null }>
          slotAudioWrites: Array<{ slotId: string; samples: number[]; samplePos?: number | null }>
        }) => Promise<{ ok: boolean; error: string | null }>
        updateMixerNode: (nodeId: string, volumeDb?: number | null, pan?: number | null, isMuted?: boolean | null) => Promise<{ ok: boolean; error: string | null }>
        listSoundFontPresets: (soundFontPath: string) => Promise<Array<{ name: string; bank: number; preset: number }>>
        inspectPlugin: (pluginPath: string) => Promise<{ pluginFormat: string; architecture: string; entryPoint: string | null; valid: boolean; error: string | null }>
        scheduleNote: (samplePos: number, instrumentId: string, pitch: number, vel: number, noteOn: boolean) => void
      }
    }
  }
}
