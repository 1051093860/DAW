import { contextBridge, ipcRenderer, webUtils } from 'electron'
import fs from 'node:fs'
import path from 'node:path'

type NativeAudioEngine = {
  play: () => void
  stop: () => void
  getPlayheadSample: () => number
  setParameter: (slot: number, value: number) => void
  configureSampler: (instrumentId: string, soundFontPath: string | null, bank: number, preset: number, gainDb: number) => void
  configureVst3: (instrumentId: string, pluginPath: string | null, pluginStorage: string | null) => { instrumentId: string; pluginPath: string | null; pluginFormat: string | null; pluginStorage: string | null; configured: boolean; valid: boolean; error: string | null }
  applyRuntimeGraph: (plan: { nodes: Array<{ id: string; name: string; kind: string; inputs: string[]; outputs: string[] }>; slots: Array<{ id: string; ownerNodeId: string; direction: string; signalType: string; channelLayout: string | null }>; edges: Array<{ fromSlotId: string; toSlotId: string; signalType: string; gainDb: number | null; isEnabled: boolean | null }>; instrumentLanes: Array<{ id: string; order: number; instrumentNodeId: string; noteInputSlotId: string; audioOutputSlotId: string }> }) => { ok: boolean; error: string | null }
  applyRuntimeGraphPatch: (patch: { mixerUpdates: Array<{ nodeId: string; volumeDb: number | null; pan: number | null; isMuted: boolean | null }>; upsertEdges: Array<{ fromSlotId: string; toSlotId: string; signalType: string; gainDb: number | null; isEnabled: boolean | null }>; removeEdges: Array<{ fromSlotId: string; toSlotId: string; signalType: string }> }) => { ok: boolean; error: string | null }
  applySchedulerBatch: (batch: { noteEvents: Array<{ samplePos: number; laneId: string; pitch: number; vel: number; noteOn: boolean }>; curveValueWrites: Array<{ targetId: string; parameter: string; value: number; samplePos?: number | null; rampDurationSamples?: number | null }>; slotAudioWrites: Array<{ slotId: string; samples: number[]; samplePos?: number | null }> }) => { ok: boolean; error: string | null }
  updateMixerNode: (nodeId: string, volumeDb?: number | null, pan?: number | null, isMuted?: boolean | null) => { ok: boolean; error: string | null }
  configureEffectVst3: (nodeId: string, pluginPath: string | null, pluginStorage: string | null) => { targetId: string; pluginPath: string | null; pluginFormat: string | null; pluginStorage: string | null; configured: boolean; valid: boolean; error: string | null }
  getGraphNodeVst3State: (nodeId: string) => { targetId: string; pluginPath: string | null; pluginFormat: string | null; pluginStorage: string | null; configured: boolean; valid: boolean; error: string | null }
  getVst3State: (instrumentId: string) => { instrumentId: string; pluginPath: string | null; pluginFormat: string | null; pluginStorage: string | null; configured: boolean; valid: boolean; error: string | null }
  scheduleNote: (samplePos: number, instrumentId: string, pitch: number, vel: number, noteOn: boolean) => void
}

type NativeAudioEngineModule = {
  listSoundFontPresets: (soundFontPath: string) => Array<{ name: string; bank: number; preset: number }>
  inspectPlugin: (pluginPath: string) => { pluginFormat: string; architecture: string; entryPoint: string | null; valid: boolean; error: string | null }
  listVst3Parameters: (pluginPath: string) => Array<{ id: number; title: string; units: string; stepCount: number; defaultNormalizedValue: number; flags: number }>
  AudioEngine: {
    create: () => NativeAudioEngine
  }
}

type AudioEngineStatus = {
  available: boolean
  error: string | null
}

let audioEngine: NativeAudioEngine | null = null
let audioEngineError: string | null = null
let audioEngineModule: NativeAudioEngineModule | null = null
let audioEngineModuleError: string | null = null

function getBundledSoundFontPath() {
  const bundledPath = path.join(__dirname, '../../../sf2/FluidR3_GM.sf2')
  return fs.existsSync(bundledPath) ? bundledPath : null
}

function loadAudioEngineModule() {
  if (audioEngineModule) {
    return audioEngineModule
  }

  if (audioEngineModuleError) {
    return null
  }

  try {
    const enginePath = path.join(__dirname, '../../../native/audio-engine/audio-engine.win32-x64-msvc.node')
    audioEngineModule = require(enginePath) as NativeAudioEngineModule
    return audioEngineModule
  } catch (err) {
    audioEngineModuleError = err instanceof Error ? err.message : 'Unknown audio engine module error'
    console.error('[preload] Failed to load audio engine module:', err)
    return null
  }
}

function getAudioEngine() {
  if (audioEngine) {
    return audioEngine
  }

  if (audioEngineError) {
    return null
  }

  const module = loadAudioEngineModule()
  if (!module) {
    audioEngineError = audioEngineModuleError ?? 'Audio engine module unavailable'
    return null
  }

  try {
    audioEngine = module.AudioEngine.create()
    console.log('[preload] Audio engine instance created')
    return audioEngine
  } catch (err) {
    audioEngineError = err instanceof Error ? err.message : 'Unknown audio engine error'
    console.error('[preload] Failed to initialize audio engine:', err)
    return null
  }
}

function getAudioEngineModule() {
  return loadAudioEngineModule()
}

function getAudioEngineStatus(): AudioEngineStatus {
  const engine = getAudioEngine()
  return {
    available: engine !== null || getAudioEngineModule() !== null,
    error: audioEngineError ?? audioEngineModuleError,
  }
}

contextBridge.exposeInMainWorld('electron', {
  // Menu actions (main -> renderer)
  onMenuAction: (cb: (channel: string) => void) => {
    const channels = [
      'file:new',
      'file:open',
      'file:save',
      'edit:undo',
      'edit:redo',
      'transport:toggle',
    ]
    channels.forEach((ch) => {
      ipcRenderer.on(ch, () => cb(ch))
    })
    return () => {
      channels.forEach((ch) => ipcRenderer.removeAllListeners(ch))
    }
  },

  // Project file IO (renderer -> main)
  openAuxWindow: (mode: 'piano-roll' | 'fragment-entry' | 'instrument', refId: string) => ipcRenderer.invoke('window:open', mode, refId),
  saveProjectFile: (data: string) => ipcRenderer.invoke('project:save', data),
  openProjectFile: () => ipcRenderer.invoke('project:open'),
  selectVstPluginFile: () => ipcRenderer.invoke('vst:select-file'),
  selectSoundFontFile: () => ipcRenderer.invoke('sf2:select-file'),
  getBundledSoundFontPath: async () => getBundledSoundFontPath(),
  getPathForFile: (file: File) => {
    try {
      return webUtils.getPathForFile(file) || null
    } catch {
      return null
    }
  },

  // Audio engine bridge lives in preload so main stays a thin shell.
  AudioEngine: {
    create: async () => getAudioEngine() !== null,
    getStatus: async () => getAudioEngineStatus(),
    play: () => getAudioEngine()?.play(),
    stop: () => getAudioEngine()?.stop(),
    getPlayheadSample: async () => getAudioEngine()?.getPlayheadSample() ?? 0,
    setParameter: (slot: number, value: number) =>
      getAudioEngine()?.setParameter(slot, value),
    configureSampler: async (instrumentId: string, soundFontPath: string | null, bank: number, preset: number, gainDb: number) => {
      try {
        getAudioEngine()?.configureSampler(instrumentId, soundFontPath, bank, preset, gainDb)
        return { ok: true, error: null }
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : 'Failed to configure sampler',
        }
      }
    },
    configureVst3: async (instrumentId: string, pluginPath: string | null, pluginStorage: string | null) => {
      const engine = getAudioEngine()
      if (!engine) {
        throw new Error(audioEngineError ?? 'Audio engine is unavailable.')
      }

      return engine.configureVst3(instrumentId, pluginPath, pluginStorage)
    },
    applyRuntimeGraph: async (plan: { nodes: Array<{ id: string; name: string; kind: string; inputs: string[]; outputs: string[] }>; slots: Array<{ id: string; ownerNodeId: string; direction: string; signalType: string; channelLayout: string | null }>; edges: Array<{ fromSlotId: string; toSlotId: string; signalType: string; gainDb: number | null; isEnabled: boolean | null }>; instrumentLanes: Array<{ id: string; order: number; instrumentNodeId: string; noteInputSlotId: string; audioOutputSlotId: string }> }) => {
      const engine = getAudioEngine()
      if (!engine) {
        throw new Error(audioEngineError ?? 'Audio engine is unavailable.')
      }

      return engine.applyRuntimeGraph(plan)
    },
    applyRuntimeGraphPatch: async (patch: { mixerUpdates: Array<{ nodeId: string; volumeDb: number | null; pan: number | null; isMuted: boolean | null }>; upsertEdges: Array<{ fromSlotId: string; toSlotId: string; signalType: string; gainDb: number | null; isEnabled: boolean | null }>; removeEdges: Array<{ fromSlotId: string; toSlotId: string; signalType: string }> }) => {
      const engine = getAudioEngine()
      if (!engine) {
        throw new Error(audioEngineError ?? 'Audio engine is unavailable.')
      }

      return engine.applyRuntimeGraphPatch(patch)
    },
    applySchedulerBatch: async (batch: { noteEvents: Array<{ samplePos: number; laneId: string; pitch: number; vel: number; noteOn: boolean }>; curveValueWrites: Array<{ targetId: string; parameter: string; value: number; samplePos?: number | null; rampDurationSamples?: number | null }>; slotAudioWrites: Array<{ slotId: string; samples: number[]; samplePos?: number | null }> }) => {
      const engine = getAudioEngine()
      if (!engine) {
        throw new Error(audioEngineError ?? 'Audio engine is unavailable.')
      }

      return engine.applySchedulerBatch(batch)
    },
    updateMixerNode: async (nodeId: string, volumeDb?: number | null, pan?: number | null, isMuted?: boolean | null) => {
      const engine = getAudioEngine()
      if (!engine) {
        throw new Error(audioEngineError ?? 'Audio engine is unavailable.')
      }

      return engine.updateMixerNode(nodeId, volumeDb, pan, isMuted)
    },
    configureEffectVst3: async (nodeId: string, pluginPath: string | null, pluginStorage: string | null) => {
      const engine = getAudioEngine()
      if (!engine) {
        throw new Error(audioEngineError ?? 'Audio engine is unavailable.')
      }

      return engine.configureEffectVst3(nodeId, pluginPath, pluginStorage)
    },
    getGraphNodeVst3State: async (nodeId: string) => {
      const engine = getAudioEngine()
      if (!engine) {
        throw new Error(audioEngineError ?? 'Audio engine is unavailable.')
      }

      return engine.getGraphNodeVst3State(nodeId)
    },
    getVst3State: async (instrumentId: string) => {
      const engine = getAudioEngine()
      if (!engine) {
        throw new Error(audioEngineError ?? 'Audio engine is unavailable.')
      }

      return engine.getVst3State(instrumentId)
    },
    listSoundFontPresets: async (soundFontPath: string) => {
      const module = getAudioEngineModule()
      if (!module) {
        throw new Error(audioEngineModuleError ?? 'Audio engine module is unavailable.')
      }

      return module.listSoundFontPresets(soundFontPath)
    },
    inspectPlugin: async (pluginPath: string) => {
      const module = getAudioEngineModule()
      if (!module) {
        throw new Error(audioEngineModuleError ?? 'Audio engine module is unavailable.')
      }

      return module.inspectPlugin(pluginPath)
    },
    listVst3Parameters: async (pluginPath: string) => {
      const module = getAudioEngineModule()
      if (!module) {
        throw new Error(audioEngineModuleError ?? 'Audio engine module is unavailable.')
      }

      return module.listVst3Parameters(pluginPath)
    },
    scheduleNote: (samplePos: number, instrumentId: string, pitch: number, vel: number, noteOn: boolean) =>
      getAudioEngine()?.scheduleNote(samplePos, instrumentId, pitch, vel, noteOn),
  },
})
