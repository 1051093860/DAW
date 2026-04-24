declare module 'audio-engine' {
  export type RuntimeGraphNodeDefinition = { id: string; name: string; kind: string; inputs: string[]; outputs: string[] }
  export type RuntimeGraphSlotDefinition = { id: string; ownerNodeId: string; direction: string; signalType: string; channelLayout: string | null }
  export type RuntimeGraphEdgeDefinition = { fromSlotId: string; toSlotId: string; signalType: string; gainDb: number | null; isEnabled: boolean | null }
  export type RuntimeGraphInstrumentLaneDefinition = { id: string; order: number; instrumentNodeId: string; noteInputSlotId: string; audioOutputSlotId: string }
  export type RuntimeGraphMixerUpdateDefinition = { nodeId: string; volumeDb: number | null; pan: number | null; isMuted: boolean | null }
  export type RuntimeGraphEdgeKeyDefinition = { fromSlotId: string; toSlotId: string; signalType: string }
  export type RuntimeGraphPatchDefinition = {
    mixerUpdates: RuntimeGraphMixerUpdateDefinition[]
    upsertEdges: RuntimeGraphEdgeDefinition[]
    removeEdges: RuntimeGraphEdgeKeyDefinition[]
  }
  export type RuntimeBatchNoteEventDefinition = { samplePos: number; laneId: string; pitch: number; vel: number; noteOn: boolean }
  export type RuntimeSlotAudioWriteDefinition = { slotId: string; samples: number[]; samplePos?: number | null }
  export type RuntimeCurveValueWriteDefinition = { targetId: string; parameter: string; value: number; samplePos?: number | null; rampDurationSamples?: number | null }
  export type RuntimeSchedulerBatchDefinition = {
    noteEvents: RuntimeBatchNoteEventDefinition[]
    curveValueWrites: RuntimeCurveValueWriteDefinition[]
    slotAudioWrites: RuntimeSlotAudioWriteDefinition[]
  }
  export type RuntimeGraphPlanDefinition = {
    nodes: RuntimeGraphNodeDefinition[]
    slots: RuntimeGraphSlotDefinition[]
    edges: RuntimeGraphEdgeDefinition[]
    instrumentLanes: RuntimeGraphInstrumentLaneDefinition[]
  }

  export function listSoundFontPresets(soundFontPath: string): Array<{ name: string; bank: number; preset: number }>
  export function inspectPlugin(pluginPath: string): { pluginFormat: string; architecture: string; entryPoint: string | null; valid: boolean; error: string | null }
  export function listVst3Parameters(pluginPath: string): Array<{ id: number; title: string; units: string; stepCount: number; defaultNormalizedValue: number; flags: number }>

  export class AudioEngine {
    static create(): AudioEngine
    play(): void
    stop(): void
    getPlayheadSample(): number
    setParameter(slot: number, value: number): void
    configureSampler(instrumentId: string, soundFontPath: string | null, bank: number, preset: number, gainDb: number): void
    configureVst3(instrumentId: string, pluginPath: string | null, pluginStorage: string | null): { instrumentId: string; pluginPath: string | null; pluginFormat: string | null; pluginStorage: string | null; configured: boolean; valid: boolean; error: string | null }
    applyRuntimeGraph(plan: RuntimeGraphPlanDefinition): { ok: boolean; error: string | null }
    applyRuntimeGraphPatch(patch: RuntimeGraphPatchDefinition): { ok: boolean; error: string | null }
    applySchedulerBatch(batch: RuntimeSchedulerBatchDefinition): { ok: boolean; error: string | null }
    updateMixerNode(nodeId: string, volumeDb?: number | null, pan?: number | null, isMuted?: boolean | null): { ok: boolean; error: string | null }
    configureEffectVst3(nodeId: string, pluginPath: string | null, pluginStorage: string | null): { targetId: string; pluginPath: string | null; pluginFormat: string | null; pluginStorage: string | null; configured: boolean; valid: boolean; error: string | null }
    getGraphNodeVst3State(nodeId: string): { targetId: string; pluginPath: string | null; pluginFormat: string | null; pluginStorage: string | null; configured: boolean; valid: boolean; error: string | null }
    getVst3State(instrumentId: string): { instrumentId: string; pluginPath: string | null; pluginFormat: string | null; pluginStorage: string | null; configured: boolean; valid: boolean; error: string | null }
    scheduleNote(samplePos: number, instrumentId: string, pitch: number, vel: number, noteOn: boolean): void
  }
}
