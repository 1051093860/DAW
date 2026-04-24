import { useEffect, useRef, useState } from 'react'
import { createDefaultInstrumentMixerState, createDefaultSamplerInstrumentConfig, ops, type PluginFormat, type SamplerInstrumentConfig } from '@daw/project-model'
import { type InstrumentId } from '@daw/shared-types'
import { useProjectStore, useTransportStore } from '@daw/store'
import { applyInstrumentFileToExistingInstrument, getDroppedFilePath, hasDroppedFiles } from '../utils/instrumentFiles'

type SoundFontPresetInfo = {
  name: string
  bank: number
  preset: number
}

type PluginInspection = {
  pluginFormat: string
  architecture: string
  entryPoint: string | null
  valid: boolean
  error: string | null
}

type Vst3RuntimeState = {
  instrumentId: string
  pluginPath: string | null
  pluginFormat: string | null
  pluginStorage: string | null
  configured: boolean
  valid: boolean
  error: string | null
}

const SAMPLER_AUDITION_KEYS = [
  { label: 'C3', pitch: 48, kind: 'white' },
  { label: 'C#3', pitch: 49, kind: 'black' },
  { label: 'D3', pitch: 50, kind: 'white' },
  { label: 'D#3', pitch: 51, kind: 'black' },
  { label: 'E3', pitch: 52, kind: 'white' },
  { label: 'F3', pitch: 53, kind: 'white' },
  { label: 'F#3', pitch: 54, kind: 'black' },
  { label: 'G3', pitch: 55, kind: 'white' },
  { label: 'G#3', pitch: 56, kind: 'black' },
  { label: 'A3', pitch: 57, kind: 'white' },
  { label: 'A#3', pitch: 58, kind: 'black' },
  { label: 'B3', pitch: 59, kind: 'white' },
  { label: 'C4', pitch: 60, kind: 'white' },
] as const

let samplerAuditionStopTimer: number | null = null

interface InstrumentWindowProps {
  instrumentId: string
}

export function InstrumentWindow({ instrumentId }: InstrumentWindowProps) {
  const project = useProjectStore((state) => state.project)
  const instrument = project.instruments.find((candidate) => candidate.id === instrumentId) ?? null
  const mixBuses = project.mixGraph.buses
  const [bundledSoundFontPath, setBundledSoundFontPath] = useState<string | null>(null)
  const [soundFontPresets, setSoundFontPresets] = useState<SoundFontPresetInfo[]>([])
  const [isLoadingSoundFontPresets, setIsLoadingSoundFontPresets] = useState(false)
  const [soundFontPresetError, setSoundFontPresetError] = useState<string | null>(null)
  const [auditionPitch, setAuditionPitch] = useState<number | null>(null)
  const [auditionError, setAuditionError] = useState<string | null>(null)
  const [dropHint, setDropHint] = useState<string | null>(null)
  const [pluginInspection, setPluginInspection] = useState<PluginInspection | null>(null)
  const [isInspectingPlugin, setIsInspectingPlugin] = useState(false)
  const [pluginInspectionError, setPluginInspectionError] = useState<string | null>(null)
  const [vst3RuntimeState, setVst3RuntimeState] = useState<Vst3RuntimeState | null>(null)
  const [isSyncingVst3Runtime, setIsSyncingVst3Runtime] = useState(false)
  const auditionHighlightTimerRef = useRef<number | null>(null)

  useEffect(() => {
    let disposed = false

    async function loadBundledSoundFontPath() {
      const path = await window.electron?.getBundledSoundFontPath?.()
      if (!disposed) {
        setBundledSoundFontPath(path ?? null)
      }
    }

    void loadBundledSoundFontPath()

    return () => {
      disposed = true
    }
  }, [])

  useEffect(() => {
    if (!instrument || instrument.kind !== 'sampler') {
      setSoundFontPresets([])
      setSoundFontPresetError(null)
      setIsLoadingSoundFontPresets(false)
      return
    }

    const soundFontPath = instrument.sampler?.soundFontPath
    if (typeof soundFontPath !== 'string' || soundFontPath.length === 0) {
      setSoundFontPresets([])
      setSoundFontPresetError(null)
      setIsLoadingSoundFontPresets(false)
      return
    }

    const resolvedInstrumentId = instrument.id
    const resolvedBank = instrument.sampler?.bank ?? 0
    const resolvedPreset = instrument.sampler?.preset ?? 0
    const resolvedSoundFontPath = soundFontPath

    let disposed = false

    async function loadSoundFontPresets() {
      setIsLoadingSoundFontPresets(true)
      setSoundFontPresetError(null)

      try {
        if (!window.electron?.AudioEngine) {
          throw new Error('Electron audio bridge is unavailable in this window.')
        }

        const presets = await window.electron.AudioEngine.listSoundFontPresets(resolvedSoundFontPath)
        if (disposed) {
          return
        }

        const nextPresets = presets ?? []
        setSoundFontPresets(nextPresets)
        setIsLoadingSoundFontPresets(false)

        if (nextPresets.length === 0) {
          return
        }

        const matchesCurrent = nextPresets.some((preset) => preset.bank === resolvedBank && preset.preset === resolvedPreset)
        if (!matchesCurrent) {
          const firstPreset = nextPresets[0]!
          updateSamplerConfig(resolvedInstrumentId, { bank: firstPreset.bank, preset: firstPreset.preset })
        }
      } catch (error) {
        if (disposed) {
          return
        }

        setSoundFontPresets([])
        setIsLoadingSoundFontPresets(false)
        setSoundFontPresetError(error instanceof Error ? error.message : 'Failed to load SoundFont presets')
      }
    }

    void loadSoundFontPresets()

    return () => {
      disposed = true
    }
  }, [instrument?.id, instrument?.kind, instrument?.sampler?.soundFontPath])

  useEffect(() => {
    if (!instrument || instrument.kind !== 'vst') {
      setPluginInspection(null)
      setPluginInspectionError(null)
      setIsInspectingPlugin(false)
      return
    }

    const pluginPath = instrument.pluginPath?.trim() ?? ''
    if (!pluginPath) {
      setPluginInspection(null)
      setPluginInspectionError(null)
      setIsInspectingPlugin(false)
      return
    }

    let disposed = false

    async function inspectPlugin() {
      setIsInspectingPlugin(true)
      setPluginInspectionError(null)

      try {
        if (!window.electron?.AudioEngine) {
          throw new Error('Electron audio bridge is unavailable in this window.')
        }

        const inspection = await window.electron.AudioEngine.inspectPlugin(pluginPath)
        if (disposed) {
          return
        }

        setPluginInspection(inspection)
        setIsInspectingPlugin(false)
      } catch (error) {
        if (disposed) {
          return
        }

        setPluginInspection(null)
        setIsInspectingPlugin(false)
        setPluginInspectionError(error instanceof Error ? error.message : 'Failed to inspect plugin binary')
      }
    }

    void inspectPlugin()

    return () => {
      disposed = true
    }
  }, [instrument?.id, instrument?.kind, instrument?.pluginPath])

  useEffect(() => {
    if (!instrument || instrument.kind !== 'vst') {
      setVst3RuntimeState(null)
      setIsSyncingVst3Runtime(false)
      return
    }

    if (!window.electron?.AudioEngine) {
      setVst3RuntimeState(null)
      setIsSyncingVst3Runtime(false)
      return
    }

    const instrumentId = instrument.id
    const pluginPath = instrument.pluginPath?.trim() || null
    const pluginFormat = instrument.pluginFormat ?? null
    const pluginStorage = instrument.pluginStorage ?? null

    let disposed = false

    async function syncVst3Runtime() {
      setIsSyncingVst3Runtime(true)

      try {
        const state = await window.electron!.AudioEngine.configureVst3(
          instrumentId,
          pluginPath,
          pluginStorage,
        )

        if (!disposed) {
          setVst3RuntimeState(state)
          setIsSyncingVst3Runtime(false)
        }
      } catch (error) {
        if (!disposed) {
          setVst3RuntimeState({
            instrumentId,
            pluginPath,
            pluginFormat,
            pluginStorage,
            configured: false,
            valid: false,
            error: error instanceof Error ? error.message : 'Failed to sync VST3 runtime state.',
          })
          setIsSyncingVst3Runtime(false)
        }
      }
    }

    void syncVst3Runtime()

    return () => {
      disposed = true
    }
  }, [instrument?.id, instrument?.kind, instrument?.pluginPath, instrument?.pluginFormat, instrument?.pluginStorage])

  useEffect(() => {
    return () => {
      if (auditionHighlightTimerRef.current !== null) {
        window.clearTimeout(auditionHighlightTimerRef.current)
      }
    }
  }, [])

  if (!instrument) {
    return <div className="entry-window-shell"><div className="panel-header">Instrument</div><div className="entry-window-empty">Instrument not found.</div></div>
  }

  if (instrument.kind === 'vst') {
    const resolvedPluginFormat = instrument.pluginFormat ?? pluginInspection?.pluginFormat ?? null
    const isLegacyVst2 = resolvedPluginFormat === 'vst2' || /\.dll$/i.test(instrument.pluginPath ?? '')
    const isSupportedVst3 = resolvedPluginFormat === 'vst3' && pluginInspection?.valid && pluginInspection.architecture === 'x64'

    return (
      <div className="entry-window-shell">
        <div className="panel-header">{instrument.name} · Instrument Panel</div>
        <div
          className="instrument-window-body"
          onDragOver={(event) => {
            if (!hasDroppedFiles(event)) {
              return
            }

            event.preventDefault()
            event.dataTransfer.dropEffect = 'copy'
            setDropHint('Drop an x64 .vst3 or .dll plugin file to replace this plugin.')
          }}
          onDragLeave={() => setDropHint(null)}
          onDrop={(event) => {
            setDropHint(null)
            event.preventDefault()
            void (async () => {
              const filePath = await getDroppedFilePath(event)
              if (!filePath) {
                setDropHint('Could not resolve the dropped plugin file path.')
                return
              }

              const result = applyInstrumentFileToExistingInstrument(instrument.id, filePath)
              if (!result.ok) {
                setDropHint(result.reason ?? 'Could not load the dropped plugin file.')
              }
            })()
          }}
        >
          <div className="inspector-properties">
            <label className="inspector-field">
              <span>Name</span>
              <input value={instrument.name} onChange={(event) => updateInstrument(instrument.id, { name: event.target.value })} />
            </label>
            <label className="inspector-field">
              <span>Kind</span>
              <input value={instrument.kind} readOnly />
            </label>
            <label className="inspector-field">
              <span>Plugin Path</span>
              <input value={instrument.pluginPath ?? ''} readOnly />
            </label>
            <label className="inspector-field">
              <span>UI Host</span>
              <input value={instrument.uiHost} readOnly />
            </label>
            <label className="inspector-field">
              <span>Plugin Format</span>
              <input value={instrument.pluginFormat ?? pluginInspection?.pluginFormat ?? ''} readOnly placeholder="Unknown" />
            </label>
            <label className="inspector-field">
              <span>Architecture</span>
              <input value={pluginInspection?.architecture ?? ''} readOnly placeholder="Not scanned yet" />
            </label>
            <label className="inspector-field">
              <span>Entry Point</span>
              <input
                value={pluginInspection?.entryPoint ?? ''}
                readOnly
                placeholder={isInspectingPlugin ? 'Inspecting plugin...' : 'No VST3 entry point found'}
              />
            </label>
            <label className="inspector-field">
              <span>Plugin Storage</span>
              <textarea
                value={instrument.pluginStorage ?? ''}
                placeholder="Optional serialized VST3 state blob stored in the project and synced to Rust runtime."
                rows={6}
                onChange={(event) => updateInstrument(instrument.id, { pluginStorage: event.target.value || null })}
              />
            </label>
            <div className="inspector-section-title compact">Lane Mixer</div>
            <label className="inspector-field">
              <span>Volume (dB)</span>
              <input
                type="number"
                value={instrument.mixer?.volumeDb ?? 0}
                onChange={(event) => updateInstrumentMixer(instrument.id, { volumeDb: Number(event.target.value) || 0 })}
              />
            </label>
            <label className="inspector-field">
              <span>Pan</span>
              <input
                type="number"
                min={-1}
                max={1}
                step={0.01}
                value={instrument.mixer?.pan ?? 0}
                onChange={(event) => updateInstrumentMixer(instrument.id, { pan: Number(event.target.value) || 0 })}
              />
            </label>
            <label className="inspector-field">
              <span>Muted</span>
              <input
                type="checkbox"
                checked={instrument.mixer?.isMuted ?? false}
                onChange={(event) => updateInstrumentMixer(instrument.id, { isMuted: event.target.checked })}
              />
            </label>
            <label className="inspector-field">
              <span>Output Bus</span>
              <select
                value={instrument.mixer?.outputBusId ?? ''}
                onChange={(event) => updateInstrumentMixer(instrument.id, { outputBusId: event.target.value || null })}
              >
                <option value="">Master</option>
                {mixBuses.map((bus) => (
                  <option key={bus.id} value={bus.id}>{bus.name}</option>
                ))}
              </select>
            </label>
            <div className="fragment-create-actions">
              <button className="inspector-action" onClick={() => void pickVstPlugin(instrument.id)}>Load Plugin</button>
              <button className="fragment-create-button" onClick={() => clearVstPlugin(instrument.id)}>Clear</button>
            </div>
            <div className="inspector-note">
              {pluginInspection?.valid
                ? `Native scan detected ${pluginInspection.pluginFormat.toUpperCase()} ${pluginInspection.architecture.toUpperCase()} via ${pluginInspection.entryPoint}.`
                : pluginInspectionError ?? pluginInspection?.error ?? 'This panel validates x64 plugin binaries and stores plugin identity for the active host path.'}
            </div>
            {isSupportedVst3 ? (
              <div className="inspector-note">This plugin matches the active host target: VST3 on x64 only.</div>
            ) : null}
            {isLegacyVst2 ? (
              <div className="inspector-note">VST2 is not hosted in the current native runtime path. Use an x64 `.vst3` build for live engine integration.</div>
            ) : null}
            {resolvedPluginFormat === 'vst3' && pluginInspection?.architecture && pluginInspection.architecture !== 'x64' ? (
              <div className="inspector-note">Only x64 VST3 plugins are supported by the current host.</div>
            ) : null}
            {!isLegacyVst2 && resolvedPluginFormat !== 'vst3' ? (
              <div className="inspector-note">Select an x64 `.vst3` or `.dll` plugin to use this instrument slot.</div>
            ) : null}
            {isSyncingVst3Runtime ? (
              <div className="inspector-note">Syncing VST3 runtime state into Rust...</div>
            ) : null}
            {vst3RuntimeState ? (
              <div className="inspector-note">
                {vst3RuntimeState.error
                  ? `Rust runtime rejected this VST state: ${vst3RuntimeState.error}`
                  : vst3RuntimeState.configured
                    ? `Rust runtime owns this VST3 slot now. Storage bytes: ${vst3RuntimeState.pluginStorage?.length ?? 0}.`
                    : 'Rust runtime has a VST3 slot reserved for this instrument, but it is not configured yet.'}
              </div>
            ) : null}
            <div className="inspector-note">VST instruments use the same dedicated panel window model. This panel now accepts x64 VST3 and x64 VST2 paths.</div>
            {dropHint ? <div className="inspector-note">{dropHint}</div> : null}
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="entry-window-shell">
      <div className="panel-header">{instrument.name} · Sampler Panel</div>
      <div
        className="instrument-window-body"
        onDragOver={(event) => {
          if (!hasDroppedFiles(event)) {
            return
          }

          event.preventDefault()
          event.dataTransfer.dropEffect = 'copy'
          setDropHint('Drop a .sf2 file to replace the current SoundFont.')
        }}
        onDragLeave={() => setDropHint(null)}
        onDrop={(event) => {
          setDropHint(null)
          event.preventDefault()
          void (async () => {
            const filePath = await getDroppedFilePath(event)
            if (!filePath) {
              setDropHint('Could not resolve the dropped SoundFont path.')
              return
            }

            const result = applyInstrumentFileToExistingInstrument(instrument.id, filePath)
            if (!result.ok) {
              setDropHint(result.reason ?? 'Could not load the dropped SoundFont file.')
            }
          })()
        }}
      >
        <div className="inspector-properties">
          <label className="inspector-field">
            <span>Name</span>
            <input value={instrument.name} onChange={(event) => updateInstrument(instrument.id, { name: event.target.value })} />
          </label>
          <label className="inspector-field">
            <span>Kind</span>
            <input value={instrument.kind} readOnly />
          </label>
          <label className="inspector-field">
            <span>SoundFont</span>
            <input value={instrument.sampler?.soundFontPath ?? ''} readOnly placeholder="No .sf2 selected" />
          </label>
          <div className="fragment-create-actions">
            <button className="inspector-action" onClick={() => void pickSamplerSoundFont(instrument.id)}>Load SF2</button>
            {bundledSoundFontPath ? (
              <button className="fragment-create-button" onClick={() => loadBundledSamplerSoundFont(instrument.id, bundledSoundFontPath)}>
                Use FluidR3 GM
              </button>
            ) : null}
            <button className="fragment-create-button" onClick={() => clearSamplerSoundFont(instrument.id)}>Clear</button>
          </div>
          <label className="inspector-field">
            <span>Preset</span>
            {soundFontPresets.length > 0 ? (
              <select
                value={formatPresetKey(instrument.sampler?.bank ?? 0, instrument.sampler?.preset ?? 0)}
                onChange={(event) => {
                  const nextPreset = parsePresetKey(event.target.value)
                  if (!nextPreset) {
                    return
                  }

                  updateSamplerConfig(instrument.id, nextPreset)
                }}
              >
                {soundFontPresets.map((preset) => (
                  <option key={formatPresetKey(preset.bank, preset.preset)} value={formatPresetKey(preset.bank, preset.preset)}>
                    {formatPresetOptionLabel(preset)}
                  </option>
                ))}
              </select>
            ) : (
              <input
                value={instrument.sampler?.soundFontPath
                  ? (isLoadingSoundFontPresets ? 'Loading presets...' : (soundFontPresetError ?? 'No presets found'))
                  : 'No .sf2 selected'}
                readOnly
              />
            )}
          </label>
          <div className="inspector-note">
            {soundFontPresets.length > 0
              ? `Selected bank ${instrument.sampler?.bank ?? 0}, preset ${instrument.sampler?.preset ?? 0}.`
              : soundFontPresetError ?? 'Load a SoundFont to browse its presets.'}
          </div>
          <div className="inspector-section-title compact">Audition</div>
          <div className="sampler-audition-shell">
            <div className="sampler-audition-keyboard">
              {SAMPLER_AUDITION_KEYS.map((key) => (
                <button
                  key={key.pitch}
                  className={`sampler-audition-key ${key.kind} ${auditionPitch === key.pitch ? 'active' : ''}`}
                  onClick={() => {
                    setAuditionError(null)
                    setAuditionPitch(key.pitch)
                    if (auditionHighlightTimerRef.current !== null) {
                      window.clearTimeout(auditionHighlightTimerRef.current)
                    }
                    auditionHighlightTimerRef.current = window.setTimeout(() => setAuditionPitch(null), 220)
                    void auditionSamplerInstrument(
                      instrument.id,
                      project.audioSettings.sampleRate,
                      key.pitch,
                      instrument.sampler ?? createDefaultSamplerInstrumentConfig(),
                    )
                      .then((error) => {
                        if (error) {
                          setAuditionError(error)
                        }
                      })
                  }}
                  disabled={!instrument.sampler?.soundFontPath}
                  title={`Audition ${key.label}`}
                >
                  <span>{key.label}</span>
                </button>
              ))}
            </div>
            <div className="sampler-audition-caption">
              {soundFontPresets.length > 0
                ? `Click a key to audition ${resolveSelectedPresetName(soundFontPresets, instrument.sampler?.bank ?? 0, instrument.sampler?.preset ?? 0)}.`
                : 'Load a SoundFont preset to audition it here.'}
            </div>
            {auditionError ? <div className="inspector-note">{auditionError}</div> : null}
          </div>
          <label className="inspector-field">
            <span>Gain (dB)</span>
            <input
              type="number"
              value={instrument.sampler?.gainDb ?? -6}
              onChange={(event) => updateSamplerConfig(instrument.id, { gainDb: Number(event.target.value) || 0 })}
            />
          </label>
          <div className="inspector-section-title compact">Lane Mixer</div>
          <label className="inspector-field">
            <span>Volume (dB)</span>
            <input
              type="number"
              value={instrument.mixer?.volumeDb ?? 0}
              onChange={(event) => updateInstrumentMixer(instrument.id, { volumeDb: Number(event.target.value) || 0 })}
            />
          </label>
          <label className="inspector-field">
            <span>Pan</span>
            <input
              type="number"
              min={-1}
              max={1}
              step={0.01}
              value={instrument.mixer?.pan ?? 0}
              onChange={(event) => updateInstrumentMixer(instrument.id, { pan: Number(event.target.value) || 0 })}
            />
          </label>
          <label className="inspector-field">
            <span>Muted</span>
            <input
              type="checkbox"
              checked={instrument.mixer?.isMuted ?? false}
              onChange={(event) => updateInstrumentMixer(instrument.id, { isMuted: event.target.checked })}
            />
          </label>
          <label className="inspector-field">
            <span>Output Bus</span>
            <select
              value={instrument.mixer?.outputBusId ?? ''}
              onChange={(event) => updateInstrumentMixer(instrument.id, { outputBusId: event.target.value || null })}
            >
              <option value="">Master</option>
              {mixBuses.map((bus) => (
                <option key={bus.id} value={bus.id}>{bus.name}</option>
              ))}
            </select>
          </label>
          <div className="inspector-note">Sampler, VST, and future mixer views should all live in dedicated windows instead of the inspector. This window is the sampler version of that model.</div>
          {dropHint ? <div className="inspector-note">{dropHint}</div> : null}
        </div>
      </div>
    </div>
  )
}

function updateInstrument(instrumentId: InstrumentId, patch: { name?: string; pluginPath?: string; pluginFormat?: PluginFormat | null; pluginStorage?: string | null; sampler?: SamplerInstrumentConfig | null; mixer?: { volumeDb: number; pan: number; isMuted: boolean; outputBusId: string | null } }) {
  const current = useProjectStore.getState().project.instruments.find((instrument) => instrument.id === instrumentId)
  if (!current) {
    return
  }

  const inversePatch = Object.fromEntries(Object.keys(patch).map((key) => [
    key,
    key === 'sampler'
      ? current.sampler ? { ...current.sampler } : null
      : key === 'mixer'
        ? current.mixer ? { ...current.mixer } : { ...createDefaultInstrumentMixerState() }
      : current[key as keyof typeof current],
  ]))

  useProjectStore.getState().dispatch({
    op: ops.updateInstrument(instrumentId, patch),
    inverse: ops.updateInstrument(instrumentId, inversePatch),
    desc: 'Update Instrument',
  })
}

function updateSamplerConfig(instrumentId: InstrumentId, patch: Partial<SamplerInstrumentConfig>) {
  const instrument = useProjectStore.getState().project.instruments.find((candidate) => candidate.id === instrumentId)
  if (!instrument || instrument.kind !== 'sampler') {
    return
  }

  updateInstrument(instrumentId, {
    sampler: {
      ...createDefaultSamplerInstrumentConfig(),
      ...(instrument.sampler ?? {}),
      ...patch,
    },
  })
}

function updateInstrumentMixer(instrumentId: InstrumentId, patch: { volumeDb?: number; pan?: number; isMuted?: boolean; outputBusId?: string | null }) {
  const instrument = useProjectStore.getState().project.instruments.find((candidate) => candidate.id === instrumentId)
  if (!instrument) {
    return
  }

  const currentMixer = {
    ...createDefaultInstrumentMixerState(),
    ...(instrument.mixer ?? {}),
  }

  updateInstrument(instrumentId, {
    mixer: {
      volumeDb: patch.volumeDb ?? currentMixer.volumeDb,
      pan: patch.pan ?? currentMixer.pan,
      isMuted: patch.isMuted ?? currentMixer.isMuted,
      outputBusId: patch.outputBusId !== undefined ? patch.outputBusId : currentMixer.outputBusId,
    },
  })
}

async function pickSamplerSoundFont(instrumentId: InstrumentId) {
  const soundFontPath = await window.electron?.selectSoundFontFile?.()
  if (!soundFontPath) {
    return
  }

  updateSamplerConfig(instrumentId, { soundFontPath })
}

function clearSamplerSoundFont(instrumentId: InstrumentId) {
  updateSamplerConfig(instrumentId, { soundFontPath: null })
}

function loadBundledSamplerSoundFont(instrumentId: InstrumentId, soundFontPath: string) {
  updateSamplerConfig(instrumentId, { soundFontPath })
}

async function pickVstPlugin(instrumentId: InstrumentId) {
  const pluginPath = await window.electron?.selectVstPluginFile?.()
  if (!pluginPath) {
    return
  }

  applyInstrumentFileToExistingInstrument(instrumentId, pluginPath)
}

function clearVstPlugin(instrumentId: InstrumentId) {
  updateInstrument(instrumentId, { pluginPath: '', pluginFormat: null, pluginStorage: null })
}

function formatPresetKey(bank: number, preset: number) {
  return `${bank}:${preset}`
}

function parsePresetKey(value: string): Pick<SamplerInstrumentConfig, 'bank' | 'preset'> | null {
  const [bankText, presetText] = value.split(':')
  const bank = Number(bankText)
  const preset = Number(presetText)
  if (!Number.isFinite(bank) || !Number.isFinite(preset)) {
    return null
  }

  return {
    bank: Math.max(0, Math.floor(bank)),
    preset: Math.max(0, Math.floor(preset)),
  }
}

function formatPresetOptionLabel(preset: SoundFontPresetInfo) {
  return `Bank ${preset.bank} · Program ${preset.preset} · ${preset.name}`
}

function resolveSelectedPresetName(presets: SoundFontPresetInfo[], bank: number, preset: number) {
  return presets.find((candidate) => candidate.bank === bank && candidate.preset === preset)?.name ?? `Bank ${bank} / Program ${preset}`
}

async function auditionSamplerInstrument(
  instrumentId: InstrumentId,
  sampleRate: 44100 | 48000,
  pitch: number,
  sampler: SamplerInstrumentConfig,
) {
  if (!window.electron) {
    return 'Electron audio bridge is unavailable.'
  }

  if (!sampler.soundFontPath) {
    return 'No SoundFont is loaded for this instrument.'
  }

  const ready = await window.electron.AudioEngine.create()
  if (!ready) {
    return 'Audio engine is not ready.'
  }

  const configureResult = await window.electron.AudioEngine.configureSampler(
    instrumentId,
    sampler.soundFontPath,
    sampler.bank,
    sampler.preset,
    sampler.gainDb,
  )

  if (!configureResult.ok) {
    return configureResult.error ?? 'Failed to configure sampler before audition.'
  }

  const transport = useTransportStore.getState()
  const isArrangementPlaying = transport.mode === 'arrangement' && transport.isPlaying
  const currentSample = await window.electron.AudioEngine.getPlayheadSample()
  const durationSamples = Math.max(1, Math.floor(sampleRate * 0.75))

  if (!isArrangementPlaying) {
    transport.startAudition()
    window.electron.AudioEngine.play()
    if (samplerAuditionStopTimer !== null) {
      window.clearTimeout(samplerAuditionStopTimer)
    }
  }

  window.electron.AudioEngine.scheduleNote(currentSample, instrumentId, pitch, 112, true)
  window.electron.AudioEngine.scheduleNote(currentSample + durationSamples, instrumentId, pitch, 0, false)

  if (!isArrangementPlaying) {
    samplerAuditionStopTimer = window.setTimeout(() => {
      window.electron?.AudioEngine.stop()
      useTransportStore.getState().stopAudition()
      samplerAuditionStopTimer = null
    }, 900)
  }

  return null
}
