import { useEffect, useRef, useState } from 'react'
import { useTransportStore, useProjectStore } from '@daw/store'
import { PatternScheduler, startPlayheadSync, type IAudioEngine, type RuntimeSchedulerBatchDefinition } from '@daw/engine-api'
import { resetAudioDebugState, setAudioDebugState } from '../stores/audio-debug-store'
import { buildProjectRuntimeGraphPlan, mixBusNodeId } from '../audio/runtimeGraphPlan'

const INIT_RETRY_DELAYS_MS = [0, 50, 150, 300]

export function useAudioEngine(enabled = true) {
  const isPlaying = useTransportStore((state) => state.isPlaying)
  const transportMode = useTransportStore((state) => state.mode)
  const project = useProjectStore((state) => state.project)
  const instruments = useProjectStore((state) => state.project.instruments)
  const engineRef = useRef<IAudioEngine | null>(null)
  const schedulerRef = useRef<PatternScheduler | null>(null)
  const [isReady, setIsReady] = useState(false)

  useEffect(() => {
    if (!enabled) {
      setIsReady(false)
      resetAudioDebugState()
      return
    }

    // Check if AudioEngine IPC bridge is available
    if (!window.electron?.AudioEngine) {
      console.warn('AudioEngine IPC bridge not available - audio playback disabled')
      return
    }

    let disposed = false
    let cleanupPlayheadSync: (() => void) | undefined

    resetAudioDebugState()

    async function initEngine() {
      try {
        let engineReady = false
        let attempts = 0

        for (const delayMs of INIT_RETRY_DELAYS_MS) {
          if (disposed) {
            return
          }

          if (delayMs > 0) {
            await new Promise((resolve) => window.setTimeout(resolve, delayMs))
          }

          try {
            attempts += 1
            engineReady = await window.electron!.AudioEngine.create()
            const status = await window.electron!.AudioEngine.getStatus()
            setAudioDebugState({
              initAttempts: attempts,
              ready: engineReady && status.available,
              lastError: status.error,
            })
          } catch {
            engineReady = false
            setAudioDebugState({
              initAttempts: attempts,
              ready: false,
              lastError: 'AudioEngine.create() failed',
            })
          }

          if (engineReady) {
            break
          }
        }

        if (disposed || !engineReady) {
          console.warn('Audio engine not initialized')
          return
        }

        // Create a wrapper object that matches IAudioEngine interface
        const engine: IAudioEngine = {
          play: () => window.electron!.AudioEngine.play(),
          stop: () => window.electron!.AudioEngine.stop(),
          getPlayheadSample: () => window.electron!.AudioEngine.getPlayheadSample(),
          setParameter: (slot: number, value: number) => 
            window.electron!.AudioEngine.setParameter(slot, value),
          configureSampler: (instrumentId: string, soundFontPath: string | null, bank: number, preset: number, gainDb: number) =>
            window.electron!.AudioEngine.configureSampler(instrumentId, soundFontPath, bank, preset, gainDb),
          configureVst3: (instrumentId: string, pluginPath: string | null, pluginStorage: string | null) =>
            window.electron!.AudioEngine.configureVst3(instrumentId, pluginPath, pluginStorage),
          applySchedulerBatch: (batch: RuntimeSchedulerBatchDefinition) =>
            window.electron!.AudioEngine.applySchedulerBatch(batch),
          scheduleNote: (samplePos: number, instrumentId: string, pitch: number, vel: number, noteOn: boolean) => 
            window.electron!.AudioEngine.scheduleNote(samplePos, instrumentId, pitch, vel, noteOn),
        }

        engineRef.current = engine
        setIsReady(true)
  setAudioDebugState({ ready: true, lastError: null })

        // Start scheduler
        const scheduler = new PatternScheduler()
        schedulerRef.current = scheduler

        scheduler.start(
          engine,
          () => useProjectStore.getState().project,
          () => useTransportStore.getState().bpm,
          () => {
            const transport = useTransportStore.getState()
            return { isPlaying: transport.isPlaying, mode: transport.mode }
          },
        )

        // Start playhead sync
        cleanupPlayheadSync = startPlayheadSync(
          engine,
          () => useTransportStore.getState().isPlaying,
          (beat) => {
            const bpm = useTransportStore.getState().bpm
            const sample = Math.round(beat * ((60 / bpm) * 48000))
            setAudioDebugState({ lastPlayheadSample: sample })
            useTransportStore.getState().setPlayhead(beat)
          },
          () => useTransportStore.getState().bpm
        )
      } catch (err) {
        console.error('Failed to initialize audio engine:', err)
        setAudioDebugState({
          ready: false,
          lastError: err instanceof Error ? err.message : 'Unknown audio init error',
        })
      }
    }

    initEngine()

    return () => {
      disposed = true
      setIsReady(false)
      engineRef.current = null
      resetAudioDebugState()
      cleanupPlayheadSync?.()
      schedulerRef.current?.stop()
      schedulerRef.current = null
    }
  }, [enabled])

  useEffect(() => {
    if (!enabled || !isReady || !engineRef.current) {
      return
    }

    let cancelled = false

    async function syncInstrumentRuntimes() {
      const runtimeGraphResult = await window.electron!.AudioEngine.applyRuntimeGraph(
        buildProjectRuntimeGraphPlan(project),
      )

      if (!runtimeGraphResult.ok && !cancelled) {
        setAudioDebugState({ lastError: runtimeGraphResult.error ?? 'Failed to apply runtime graph plan' })
        return
      }

      for (const instrument of instruments) {
        const mixer = instrument.mixer ?? { volumeDb: 0, pan: 0, isMuted: false }
        const mixerResult = await window.electron!.AudioEngine.updateMixerNode(
          `lane:${instrument.id}:mixer-device`,
          mixer.volumeDb,
          mixer.pan,
          mixer.isMuted,
        )

        if (!mixerResult.ok && !cancelled) {
          setAudioDebugState({ lastError: mixerResult.error ?? `Failed to update mixer for ${instrument.name}` })
        }

        if (instrument.kind === 'sampler') {
          const sampler = instrument.sampler ?? null
          const result = await engineRef.current!.configureSampler(
            instrument.id,
            sampler?.soundFontPath ?? null,
            sampler?.bank ?? 0,
            sampler?.preset ?? 0,
            sampler?.gainDb ?? -6,
          )

          if (!result.ok && !cancelled) {
            setAudioDebugState({ lastError: result.error ?? `Failed to configure sampler ${instrument.name}` })
          }

          continue
        }

        const result = await engineRef.current!.configureVst3(
          instrument.id,
          instrument.pluginPath?.trim() || null,
          instrument.pluginStorage ?? null,
        )

        if (!result.valid && !cancelled && result.error) {
          setAudioDebugState({ lastError: result.error })
        }
      }

      for (const bus of project.mixGraph.buses) {
        const mixerResult = await window.electron!.AudioEngine.updateMixerNode(
          mixBusNodeId(bus.id),
          bus.mixer.volumeDb,
          bus.mixer.pan,
          bus.mixer.isMuted,
        )

        if (!mixerResult.ok && !cancelled) {
          setAudioDebugState({ lastError: mixerResult.error ?? `Failed to update bus mixer ${bus.name}` })
        }
      }
    }

    void syncInstrumentRuntimes()

    return () => {
      cancelled = true
    }
  }, [enabled, instruments, isReady, project])

  useEffect(() => {
    if (!enabled || !isReady || !engineRef.current) {
      return
    }

    if (transportMode !== 'stopped' && isPlaying) {
      setAudioDebugState({ lastCommand: 'play' })
      engineRef.current.play()
    } else {
      setAudioDebugState({ lastCommand: 'stop' })
      engineRef.current.stop()
      setAudioDebugState({ lastPlayheadSample: 0 })
    }
  }, [enabled, isPlaying, isReady, transportMode])

  return engineRef.current
}
