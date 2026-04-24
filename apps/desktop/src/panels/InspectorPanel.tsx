import { useEffect, useState } from 'react'
import { newId, type InstrumentId, type NoteId } from '@daw/shared-types'
import { createDefaultInstrumentMixerState, createDefaultSamplerInstrumentConfig, ops, type EnvelopeFragmentEntry, type Fragment, type FragmentKind, type Pattern, type PianoRollFragmentEntry, type StrudelLiveCodingEntry } from '@daw/project-model'
import { useProjectStore, useUIStore } from '@daw/store'
import { openFragmentEntryWindow } from '../utils/openFragmentEntryWindow'
import { openInstrumentWindow } from '../utils/openInstrumentWindow'
import { getDroppedFilePath, hasDroppedFiles, importInstrumentFromFile } from '../utils/instrumentFiles'

export function InspectorPanel() {
  const project = useProjectStore((state) => state.project)
  const ui = useUIStore()
  const [instrumentDropActive, setInstrumentDropActive] = useState(false)
  const selectedFragment = project.fragments.find((fragment) => fragment.id === ui.selectedFragmentId) ?? null
  const selectedEntry = selectedFragment?.entries.find((entry) => entry.id === ui.selectedFragmentEntryId) ?? selectedFragment?.entries[0] ?? null
  const selectedPlacement = project.tracks.flatMap((track) => track.placements).find((placement) => placement.id === ui.selectedPlacementId) ?? null
  const selectedInstrument = project.instruments.find((instrument) => instrument.id === ui.selectedInstrumentId) ?? project.instruments[0] ?? null

  if (ui.inspectorMode === 'settings') {
    return (
      <div className="sidebar-scroll inspector-body">
        <div className="inspector-section-title">Music Settings</div>
        <label className="inspector-field">
          <span>BPM</span>
          <input value={project.bpm} type="number" onChange={(event) => updateProjectNumber('bpm', Number(event.target.value))} />
        </label>
        <label className="inspector-field">
          <span>Sample Rate</span>
          <select value={project.audioSettings.sampleRate} onChange={(event) => updateAudioSettings({ sampleRate: Number(event.target.value) as 44100 | 48000 })}>
            <option value={44100}>44100</option>
            <option value={48000}>48000</option>
          </select>
        </label>
        <label className="inspector-field">
          <span>Buffer Size</span>
          <select value={project.audioSettings.bufferSize} onChange={(event) => updateAudioSettings({ bufferSize: Number(event.target.value) as 128 | 256 | 512 | 1024 })}>
            <option value={128}>128</option>
            <option value={256}>256</option>
            <option value={512}>512</option>
            <option value={1024}>1024</option>
          </select>
        </label>
        <div className="inspector-section-title compact">Mix Graph</div>
        <div className="inspector-note">Instrument lanes can route to master or into user buses. Bus output targets only allow master or earlier buses so the runtime graph stays acyclic.</div>
        {project.mixGraph.buses.map((bus, index) => (
          <div key={bus.id} className="inspector-properties">
            <label className="inspector-field">
              <span>Bus Name</span>
              <input value={bus.name} onChange={(event) => updateMixBus(bus.id, { name: event.target.value })} />
            </label>
            <label className="inspector-field">
              <span>Output</span>
              <select
                value={bus.mixer.outputBusId ?? ''}
                onChange={(event) => updateMixBus(bus.id, {
                  mixer: {
                    ...bus.mixer,
                    outputBusId: event.target.value || null,
                  },
                })}
              >
                <option value="">Master</option>
                {project.mixGraph.buses.slice(0, index).map((targetBus) => (
                  <option key={targetBus.id} value={targetBus.id}>{targetBus.name}</option>
                ))}
              </select>
            </label>
            <label className="inspector-field">
              <span>Volume (dB)</span>
              <input
                type="number"
                value={bus.mixer.volumeDb}
                onChange={(event) => updateMixBus(bus.id, {
                  mixer: {
                    ...bus.mixer,
                    volumeDb: Number(event.target.value) || 0,
                  },
                })}
              />
            </label>
            <label className="inspector-field">
              <span>Pan</span>
              <input
                type="number"
                min={-1}
                max={1}
                step={0.01}
                value={bus.mixer.pan}
                onChange={(event) => updateMixBus(bus.id, {
                  mixer: {
                    ...bus.mixer,
                    pan: Number(event.target.value) || 0,
                  },
                })}
              />
            </label>
            <label className="inspector-field">
              <span>Muted</span>
              <input
                type="checkbox"
                checked={bus.mixer.isMuted}
                onChange={(event) => updateMixBus(bus.id, {
                  mixer: {
                    ...bus.mixer,
                    isMuted: event.target.checked,
                  },
                })}
              />
            </label>
            <div className="fragment-create-actions">
              <button className="fragment-create-button" onClick={() => removeMixBus(bus.id)}>Delete Bus</button>
            </div>
          </div>
        ))}
        <div className="fragment-create-actions">
          <button className="inspector-action" onClick={addMixBus}>Add Bus</button>
        </div>
        <div className="inspector-note">Electron/Node only sends project config and control events to Rust. Audio rendering and visualization preprocessing stay in Rust.</div>
      </div>
    )
  }

  if (ui.inspectorMode === 'midi') {
    return (
      <div className="sidebar-scroll inspector-body">
        <div className="inspector-section-title">MIDI I/O</div>
        <label className="inspector-field">
          <span>Input</span>
          <input value={project.midiSettings.inputDevice ?? ''} onChange={(event) => updateMidiSettings({ inputDevice: event.target.value || null })} />
        </label>
        <label className="inspector-field">
          <span>Output</span>
          <input value={project.midiSettings.outputDevice ?? ''} onChange={(event) => updateMidiSettings({ outputDevice: event.target.value || null })} />
        </label>
        <label className="inspector-field">
          <span>Clock In</span>
          <input value={project.midiSettings.clockInput ?? ''} onChange={(event) => updateMidiSettings({ clockInput: event.target.value || null })} />
        </label>
        <label className="inspector-field">
          <span>Clock Out</span>
          <input value={project.midiSettings.clockOutput ?? ''} onChange={(event) => updateMidiSettings({ clockOutput: event.target.value || null })} />
        </label>
      </div>
    )
  }

  if (ui.inspectorMode === 'instruments') {
    return (
      <div
        className={`sidebar-scroll inspector-body ${instrumentDropActive ? 'instrument-drop-active' : ''}`}
        onDragOver={(event) => {
          if (!hasDroppedFiles(event)) {
            return
          }

          event.preventDefault()
          event.dataTransfer.dropEffect = 'copy'
          setInstrumentDropActive(true)
        }}
        onDragLeave={() => setInstrumentDropActive(false)}
        onDrop={(event) => {
          setInstrumentDropActive(false)
          event.preventDefault()
          void (async () => {
            const filePath = await getDroppedFilePath(event)
            if (!filePath) {
              return
            }

            const nextInstrument = importInstrumentFromFile(filePath)
            if (nextInstrument) {
              openInstrumentWindow(nextInstrument.id)
            }
          })()
        }}
      >
        <div className="inspector-row">
          <div className="inspector-section-title">Project Instruments</div>
          <button className="inspector-action" onClick={addSamplerInstrument}>Add Sampler</button>
        </div>
        <div className="instrument-list">
          {project.instruments.map((instrument) => (
            <button
              key={instrument.id}
              className={`instrument-card ${instrument.id === selectedInstrument?.id ? 'selected' : ''}`}
              onClick={() => {
                ui.set({ selectedInstrumentId: instrument.id, inspectorMode: 'instruments' })
                openInstrumentWindow(instrument.id)
              }}
            >
              <span>{instrument.name}</span>
              <span>{instrument.kind === 'sampler' ? 'Sampler Panel' : 'Plugin Panel'}</span>
            </button>
          ))}
        </div>

        <div className="inspector-note">
          Click an instrument to open its dedicated panel window. SF2 sampler, VST UI handoff, and future mixer surfaces all use this window model instead of the inspector.
        </div>
        <div className="inspector-note">You can also drag `.sf2` or x64 `.vst3` files onto this panel to create the corresponding instrument and open its window.</div>
      </div>
    )
  }

  return (
    <div className="sidebar-scroll inspector-body">
      <div className="inspector-section-title">Fragment Properties</div>
      {selectedFragment ? (
        <>
          <div className="fragment-property-header">
            <span className="fragment-card-color" style={{ backgroundColor: selectedFragment.color }} />
            <div>
              <div className="fragment-card-title">{selectedFragment.name}</div>
              <div className="fragment-card-meta">{selectedFragment.lengthBeats} beats · {describeFragmentKind(selectedFragment.kind, selectedFragment.entries.length)}</div>
            </div>
          </div>
          {selectedPlacement ? (
            <div className="inspector-note">Arrangement placement at beat {selectedPlacement.startBeat} for {selectedPlacement.durationBeats} beats.</div>
          ) : null}
          <div className="inspector-properties">
            <label className="inspector-field">
              <span>Kind</span>
              <select
                value={selectedFragment.kind}
                onChange={(event) => convertFragmentKind(selectedFragment.id, event.target.value as FragmentKind, ui.set)}
              >
                <option value="piano-roll-bank">Piano Roll Bank</option>
                <option value="strudel-livecoding">Strudel</option>
                <option value="envelope">Envelope</option>
              </select>
            </label>
            <label className="inspector-field">
              <span>Name</span>
              <input value={selectedFragment.name} onChange={(event) => updateFragment(selectedFragment.id, { name: event.target.value })} />
            </label>
            <label className="inspector-field">
              <span>Length</span>
              <input type="number" value={selectedFragment.lengthBeats} onChange={(event) => updateFragment(selectedFragment.id, { lengthBeats: Number(event.target.value) })} />
            </label>
          </div>
          <div className="inspector-section-title compact">Entries</div>
          {selectedFragment.kind === 'piano-roll-bank' ? (
            <div className="lane-list">
              {selectedFragment.entries.map((entry) => {
                if (entry.type !== 'piano-roll') {
                  return null
                }

                return (
                  <PianoRollLaneRow
                    key={entry.id}
                    fragment={selectedFragment}
                    entry={entry}
                    isSelected={entry.id === selectedEntry?.id}
                    instruments={project.instruments}
                    patterns={project.patterns}
                    onSelectEntry={(entryId) => {
                      ui.set({ selectedFragmentEntryId: entryId as never, selectedFragmentId: selectedFragment.id, inspectorMode: 'fragment' })
                    }}
                  />
                )
              })}
            </div>
          ) : (
            <div className="fragment-entry-list vertical">
              {selectedFragment.entries.map((entry) => (
                <button
                  key={entry.id}
                  className={`fragment-entry-chip ${entry.id === selectedEntry?.id ? 'selected' : ''}`}
                  onClick={() => {
                    ui.set({ selectedFragmentEntryId: entry.id, selectedFragmentId: selectedFragment.id, inspectorMode: 'fragment' })
                    openFragmentEntryWindow(entry.id)
                  }}
                >
                  <span>{entry.name}</span>
                  <span className="fragment-entry-kind">{entry.type}</span>
                </button>
              ))}
            </div>
          )}
          {selectedEntry ? <EntryDetails entryId={selectedEntry.id} fragmentId={selectedFragment.id} /> : null}
        </>
      ) : (
        <div className="inspector-note">Select a fragment in the browser or arrangement to inspect it here.</div>
      )}
    </div>
  )
}

function EntryDetails({ entryId, fragmentId }: { entryId: string; fragmentId: string }) {
  const project = useProjectStore((state) => state.project)
  const fragment = project.fragments.find((candidate) => candidate.id === fragmentId)
  const entry = fragment?.entries.find((candidate) => candidate.id === entryId)
  const instruments = project.instruments
  const [vst3Parameters, setVst3Parameters] = useState<Array<{ id: number; title: string; units: string }>>([])
  const [vst3ParameterError, setVst3ParameterError] = useState<string | null>(null)
  const targetInstrument = entry?.type === 'envelope' && entry.targetInstrumentId
    ? instruments.find((instrument) => instrument.id === entry.targetInstrumentId) ?? null
    : null

  useEffect(() => {
    let cancelled = false

    async function loadVst3Parameters() {
      if (
        entry?.type !== 'envelope'
        || !targetInstrument
        || targetInstrument.kind !== 'vst'
        || !targetInstrument.pluginPath
        || !window.electron?.AudioEngine?.listVst3Parameters
      ) {
        setVst3Parameters([])
        setVst3ParameterError(null)
        return
      }

      try {
        const parameters = await window.electron.AudioEngine.listVst3Parameters(targetInstrument.pluginPath)
        if (cancelled) {
          return
        }

        setVst3Parameters(parameters.map((parameter) => ({
          id: parameter.id,
          title: parameter.title,
          units: parameter.units,
        })))
        setVst3ParameterError(null)
      } catch (error) {
        if (cancelled) {
          return
        }

        setVst3Parameters([])
        setVst3ParameterError(error instanceof Error ? error.message : 'Failed to load VST3 parameters')
      }
    }

    void loadVst3Parameters()

    return () => {
      cancelled = true
    }
  }, [entry?.type, targetInstrument?.id, targetInstrument?.kind, targetInstrument?.pluginPath])

  if (!fragment || !entry) {
    return null
  }

  if (entry.type === 'piano-roll') {
    return (
      <div className="inspector-note">
        This piano-roll-bank fragment exposes one piano roll per instrument. Current lane: {entry.instrumentId ? instruments.find((instrument) => instrument.id === entry.instrumentId)?.name ?? 'instrument' : 'no instrument'}.
      </div>
    )
  }

  if (entry.type === 'strudel-livecoding') {
    return <div className="inspector-note">Strudel code is edited in a CodeMirror window. Current length: {entry.code.length} chars.</div>
  }

  return (
    <div className="inspector-properties">
      <label className="inspector-field">
        <span>Target Instrument</span>
        <select
          value={entry.targetInstrumentId ?? ''}
          onChange={(event) => updateEnvelopeEntry(fragmentId, entry.id, {
            targetInstrumentId: (event.target.value || null) as InstrumentId | null,
          })}
        >
          <option value="">None</option>
          {instruments.map((instrument) => (
            <option key={instrument.id} value={instrument.id}>
              {instrument.name}
            </option>
          ))}
        </select>
      </label>
      <label className="inspector-field">
        <span>Target</span>
        <select
          value={entry.target.type}
          onChange={(event) => {
            const nextType = event.target.value as EnvelopeFragmentEntry['target']['type']
            updateEnvelopeEntry(fragmentId, entry.id, {
              target: nextType === 'vst3-param'
                ? { type: 'vst3-param', parameterId: entry.target.type === 'vst3-param' ? entry.target.parameterId : '0' }
                : { type: nextType },
            })
          }}
        >
          <option value="mixer-volume-db">Mixer Volume</option>
          <option value="mixer-pan">Mixer Pan</option>
          <option value="vst3-param" disabled={!targetInstrument || targetInstrument.kind !== 'vst'}>
            VST3 Parameter
          </option>
        </select>
      </label>
      {entry.target.type === 'vst3-param' ? (
        <>
          <label className="inspector-field">
            <span>Parameter</span>
            <select
              value={entry.target.parameterId}
              onChange={(event) => updateEnvelopeEntry(fragmentId, entry.id, {
                target: { type: 'vst3-param', parameterId: event.target.value || '0' },
              })}
            >
              {vst3Parameters.length === 0 ? (
                <option value={entry.target.parameterId}>
                  {targetInstrument?.kind === 'vst' ? 'No probed parameters' : 'Select a VST instrument first'}
                </option>
              ) : null}
              {vst3Parameters.map((parameter) => (
                <option key={parameter.id} value={String(parameter.id)}>
                  {parameter.title || `Parameter ${parameter.id}`}{parameter.units ? ` (${parameter.units})` : ''}
                </option>
              ))}
            </select>
          </label>
          <label className="inspector-field">
            <span>Parameter ID</span>
            <input
              value={entry.target.parameterId}
              onChange={(event) => updateEnvelopeEntry(fragmentId, entry.id, {
                target: { type: 'vst3-param', parameterId: event.target.value.trim() || '0' },
              })}
            />
          </label>
          {vst3ParameterError ? <div className="inspector-note">{vst3ParameterError}</div> : null}
        </>
      ) : null}
      <div className="inspector-note">
        Envelope editor uses normalized points. Current automation target: {describeEnvelopeTarget(entry)}.
      </div>
    </div>
  )
}

function describeFragmentKind(kind: 'piano-roll-bank' | 'strudel-livecoding' | 'envelope', entryCount: number) {
  if (kind === 'piano-roll-bank') {
    return `${entryCount} piano rolls`
  }

  if (kind === 'strudel-livecoding') {
    return 'single strudel program'
  }

  return 'single envelope curve'
}

function updateProjectNumber(field: 'bpm', value: number) {
  useProjectStore.getState().dispatch({
    op: ops.updateProjectMetadata({ [field]: value }),
    inverse: ops.updateProjectMetadata({ [field]: useProjectStore.getState().project[field] }),
    desc: 'Update Project Settings',
  })
}

function updateAudioSettings(patch: Parameters<typeof ops.updateAudioSettings>[0]) {
  const current = useProjectStore.getState().project.audioSettings
  useProjectStore.getState().dispatch({
    op: ops.updateAudioSettings(patch),
    inverse: ops.updateAudioSettings(Object.fromEntries(Object.keys(patch).map((key) => [key, current[key as keyof typeof current]]))),
    desc: 'Update Audio Settings',
  })
}

function updateMidiSettings(patch: Parameters<typeof ops.updateMidiSettings>[0]) {
  const current = useProjectStore.getState().project.midiSettings
  useProjectStore.getState().dispatch({
    op: ops.updateMidiSettings(patch),
    inverse: ops.updateMidiSettings(Object.fromEntries(Object.keys(patch).map((key) => [key, current[key as keyof typeof current]]))),
    desc: 'Update MIDI Settings',
  })
}

function updateFragment(fragmentId: string, patch: { name?: string; lengthBeats?: number }) {
  const current = useProjectStore.getState().project.fragments.find((fragment) => fragment.id === fragmentId)
  if (!current) {
    return
  }

  useProjectStore.getState().dispatch({
    op: ops.updateFragment(fragmentId as never, patch),
    inverse: ops.updateFragment(fragmentId as never, Object.fromEntries(Object.keys(patch).map((key) => [key, current[key as keyof typeof current]]))),
    desc: 'Update Fragment',
  })
}

function convertFragmentKind(fragmentId: string, nextKind: FragmentKind, setUI: ReturnType<typeof useUIStore.getState>['set']) {
  const store = useProjectStore.getState()
  const fragment = store.project.fragments.find((candidate) => candidate.id === fragmentId)
  if (!fragment || fragment.kind === nextKind) {
    return
  }

  const currentPatterns = store.project.patterns
  const currentFragmentSnapshot = fragment
  const nextState = buildConvertedFragmentState(fragment, nextKind, store.project.instruments, currentPatterns)
  const nextSelectedEntryId = nextState.entries[0]?.id ?? null

  store.dispatch({
    op: (draft) => {
      const draftFragment = draft.fragments.find((candidate) => candidate.id === fragmentId)
      if (!draftFragment) {
        return
      }

      draftFragment.kind = nextKind
      draftFragment.entries = nextState.entries
      draft.patterns = nextState.patterns
    },
    inverse: (draft) => {
      const draftFragment = draft.fragments.find((candidate) => candidate.id === fragmentId)
      if (!draftFragment) {
        return
      }

      draftFragment.kind = currentFragmentSnapshot.kind
      draftFragment.entries = currentFragmentSnapshot.entries
      draft.patterns = currentPatterns
    },
    desc: 'Change Fragment Kind',
  })

  setUI({
    selectedFragmentId: fragmentId as never,
    selectedFragmentEntryId: nextSelectedEntryId as never,
    inspectorMode: 'fragment',
  })
}

function addSamplerInstrument() {
  const instrument = {
    id: newId<InstrumentId>(),
    name: `Sampler ${useProjectStore.getState().project.instruments.filter((candidate) => candidate.kind === 'sampler').length + 1}`,
    kind: 'sampler' as const,
    uiHost: 'electron' as const,
    mixer: createDefaultInstrumentMixerState(),
    sampler: createDefaultSamplerInstrumentConfig(),
  }

  useProjectStore.getState().dispatch({
    op: ops.addInstrument(instrument),
    inverse: ops.removeInstrument(instrument.id),
    desc: 'Add Sampler Instrument',
  })
  useUIStore.getState().set({ selectedInstrumentId: instrument.id, inspectorMode: 'instruments' })
}

function buildConvertedFragmentState(
  fragment: Fragment,
  nextKind: FragmentKind,
  instruments: Array<{ id: InstrumentId; name: string }>,
  patterns: Pattern[]
) {
  const currentPianoEntries = fragment.entries.filter((entry): entry is PianoRollFragmentEntry => entry.type === 'piano-roll')
  const currentPatternIds = new Set(currentPianoEntries.map((entry) => entry.patternId))

  if (nextKind === 'piano-roll-bank') {
    const nextPatterns = patterns.filter((pattern) => !currentPatternIds.has(pattern.id))
    const entries = instruments.map((instrument, index) => {
      const existingEntry = currentPianoEntries.find((entry) => entry.instrumentId === instrument.id) ?? currentPianoEntries[index]
      if (existingEntry) {
        const existingPattern = patterns.find((pattern) => pattern.id === existingEntry.patternId)
        if (existingPattern && !nextPatterns.some((pattern) => pattern.id === existingPattern.id)) {
          nextPatterns.push(existingPattern)
        }

        return {
          ...existingEntry,
          name: instrument.name,
          instrumentId: instrument.id,
        } satisfies PianoRollFragmentEntry
      }

      const pattern: Pattern = {
        id: newId(),
        name: `${fragment.name} · ${instrument.name}`,
        durationBeats: fragment.lengthBeats,
        notes: [],
      }
      nextPatterns.push(pattern)

      return {
        id: newId(),
        type: 'piano-roll',
        name: instrument.name,
        patternId: pattern.id,
        instrumentId: instrument.id,
      } satisfies PianoRollFragmentEntry
    })

    return { entries, patterns: nextPatterns }
  }

  if (nextKind === 'strudel-livecoding') {
    const nextPatterns = patterns.filter((pattern) => !currentPatternIds.has(pattern.id))
    const existing = fragment.entries.find((entry): entry is StrudelLiveCodingEntry => entry.type === 'strudel-livecoding')
    return {
      entries: [
        existing ?? {
          id: newId(),
          type: 'strudel-livecoding',
          name: `${fragment.name} Strudel`,
          code: 'note("c4 e4 g4").slow(2)',
        },
      ],
      patterns: nextPatterns,
    }
  }

  const nextPatterns = patterns.filter((pattern) => !currentPatternIds.has(pattern.id))
  const existing = fragment.entries.find((entry): entry is EnvelopeFragmentEntry => entry.type === 'envelope')
  return {
    entries: [
      existing ?? {
        id: newId(),
        type: 'envelope',
        name: `${fragment.name} Envelope`,
        targetInstrumentId: instruments[0]?.id ?? null,
        target: { type: 'mixer-volume-db' },
        points: [
          { x: 0, y: 0.05 },
          { x: 0.24, y: 0.92 },
          { x: 0.56, y: 0.44 },
          { x: 1, y: 0.12 },
        ],
      },
    ],
    patterns: nextPatterns,
  }
}

function describeEnvelopeTarget(entry: EnvelopeFragmentEntry) {
  if (entry.target.type === 'mixer-pan') {
    return 'lane mixer pan'
  }

  if (entry.target.type === 'vst3-param') {
    return `vst3 parameter ${entry.target.parameterId}`
  }

  return 'lane mixer volume'
}

function PianoRollLaneRow({
  fragment,
  entry,
  isSelected,
  instruments,
  patterns,
  onSelectEntry,
}: {
  fragment: Fragment
  entry: PianoRollFragmentEntry
  isSelected: boolean
  instruments: Array<{ id: InstrumentId; name: string }>
  patterns: Pattern[]
  onSelectEntry: (entryId: PianoRollFragmentEntry['id']) => void
}) {
  const [copyTargetEntryId, setCopyTargetEntryId] = useState(() => getDefaultCopyTargetEntryId(fragment, entry.id))
  const [swapInstrumentId, setSwapInstrumentId] = useState(() => getDefaultSwapInstrumentId(fragment, entry.instrumentId))
  const instrumentName = instruments.find((instrument) => instrument.id === entry.instrumentId)?.name ?? entry.name
  const patternName = patterns.find((pattern) => pattern.id === entry.patternId)?.name ?? 'Untitled pattern'
  const copyTargets = fragment.entries.filter((candidate): candidate is PianoRollFragmentEntry => candidate.type === 'piano-roll' && candidate.id !== entry.id)
  const swapTargets = instruments.filter((instrument) => instrument.id !== entry.instrumentId)

  return (
    <div className={`lane-row ${isSelected ? 'selected' : ''}`}>
      <button
        className="lane-row-main"
        onClick={() => {
          onSelectEntry(entry.id)
          openFragmentEntryWindow(entry.id)
        }}
      >
        <span className="lane-row-title">{instrumentName}</span>
        <span className="lane-row-meta">{patternName}</span>
        <span className="lane-row-open">Open</span>
      </button>
      <div className="lane-row-tools">
        <div className="lane-row-tool-group">
          <select
            className="lane-row-select"
            value={copyTargetEntryId}
            onClick={(event) => event.stopPropagation()}
            onChange={(event) => setCopyTargetEntryId(event.target.value)}
          >
            {copyTargets.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                Copy to {instruments.find((instrument) => instrument.id === candidate.instrumentId)?.name ?? candidate.name}
              </option>
            ))}
          </select>
          <button
            className="fragment-card-action"
            disabled={copyTargets.length === 0}
            onClick={(event) => {
              event.stopPropagation()
              copyPianoRollLane(fragment.id, entry.id, copyTargetEntryId || copyTargets[0]?.id)
            }}
          >
            Copy
          </button>
        </div>
        <div className="lane-row-tool-group">
          <select
            className="lane-row-select"
            value={swapInstrumentId}
            onClick={(event) => event.stopPropagation()}
            onChange={(event) => setSwapInstrumentId(event.target.value)}
          >
            {swapTargets.map((instrument) => (
              <option key={instrument.id} value={instrument.id}>
                Swap with {instrument.name}
              </option>
            ))}
          </select>
          <button
            className="fragment-card-action"
            disabled={swapTargets.length === 0}
            onClick={(event) => {
              event.stopPropagation()
              const nextInstrumentId = (swapInstrumentId || swapTargets[0]?.id || null) as InstrumentId | null
              replacePianoRollLaneInstrument(fragment.id, entry.id, nextInstrumentId)
            }}
          >
            Swap
          </button>
          <button
            className="fragment-card-action danger"
            onClick={(event) => {
              event.stopPropagation()
              clearPianoRollLane(entry.patternId)
            }}
          >
            Clear
          </button>
        </div>
      </div>
    </div>
  )
}

function copyPianoRollLane(fragmentId: string, sourceEntryId: string, targetEntryId?: string) {
  if (!targetEntryId || sourceEntryId === targetEntryId) {
    return
  }

  const store = useProjectStore.getState()
  const fragment = store.project.fragments.find((candidate) => candidate.id === fragmentId)
  if (!fragment || fragment.kind !== 'piano-roll-bank') {
    return
  }

  const sourceEntry = fragment.entries.find((candidate): candidate is PianoRollFragmentEntry => candidate.type === 'piano-roll' && candidate.id === sourceEntryId)
  const targetEntry = fragment.entries.find((candidate): candidate is PianoRollFragmentEntry => candidate.type === 'piano-roll' && candidate.id === targetEntryId)
  if (!sourceEntry || !targetEntry) {
    return
  }

  const sourcePattern = store.project.patterns.find((candidate) => candidate.id === sourceEntry.patternId)
  const targetPattern = store.project.patterns.find((candidate) => candidate.id === targetEntry.patternId)
  if (!sourcePattern || !targetPattern) {
    return
  }

  const previousNotes = targetPattern.notes.map((note) => ({ ...note }))
  const nextNotes = sourcePattern.notes.map((note) => ({ ...note, id: newId<NoteId>() }))

  store.dispatch({
    op: ops.updatePattern(targetPattern.id, { notes: nextNotes }),
    inverse: ops.updatePattern(targetPattern.id, { notes: previousNotes }),
    desc: 'Copy Piano Roll Lane',
  })
}

function clearPianoRollLane(patternId: string) {
  const store = useProjectStore.getState()
  const pattern = store.project.patterns.find((candidate) => candidate.id === patternId)
  if (!pattern || pattern.notes.length === 0) {
    return
  }

  store.dispatch({
    op: ops.updatePattern(pattern.id, { notes: [] }),
    inverse: ops.updatePattern(pattern.id, { notes: pattern.notes.map((note) => ({ ...note })) }),
    desc: 'Clear Piano Roll Lane',
  })
}

function replacePianoRollLaneInstrument(fragmentId: string, entryId: string, nextInstrumentId: InstrumentId | null) {
  if (!nextInstrumentId) {
    return
  }

  const store = useProjectStore.getState()
  const fragment = store.project.fragments.find((candidate) => candidate.id === fragmentId)
  if (!fragment || fragment.kind !== 'piano-roll-bank') {
    return
  }

  const sourceEntry = fragment.entries.find((candidate): candidate is PianoRollFragmentEntry => candidate.type === 'piano-roll' && candidate.id === entryId)
  const targetEntry = fragment.entries.find((candidate): candidate is PianoRollFragmentEntry => candidate.type === 'piano-roll' && candidate.instrumentId === nextInstrumentId)
  const nextInstrument = store.project.instruments.find((candidate) => candidate.id === nextInstrumentId)
  if (!sourceEntry || !targetEntry || !nextInstrument || sourceEntry.instrumentId === nextInstrumentId) {
    return
  }

  const sourceInstrument = store.project.instruments.find((candidate) => candidate.id === sourceEntry.instrumentId)
  const sourcePattern = store.project.patterns.find((candidate) => candidate.id === sourceEntry.patternId)
  const targetPattern = store.project.patterns.find((candidate) => candidate.id === targetEntry.patternId)

  store.dispatch({
    op: (draft) => {
      const draftFragment = draft.fragments.find((candidate) => candidate.id === fragmentId)
      if (!draftFragment || draftFragment.kind !== 'piano-roll-bank') {
        return
      }

      const draftSourceEntry = draftFragment.entries.find((candidate): candidate is PianoRollFragmentEntry => candidate.type === 'piano-roll' && candidate.id === entryId)
      const draftTargetEntry = draftFragment.entries.find((candidate): candidate is PianoRollFragmentEntry => candidate.type === 'piano-roll' && candidate.instrumentId === nextInstrumentId)
      if (!draftSourceEntry || !draftTargetEntry) {
        return
      }

      const previousInstrumentId = draftSourceEntry.instrumentId
      draftSourceEntry.instrumentId = nextInstrumentId
      draftSourceEntry.name = nextInstrument.name
      draftTargetEntry.instrumentId = previousInstrumentId
      draftTargetEntry.name = sourceInstrument?.name ?? draftTargetEntry.name

      const draftSourcePattern = draft.patterns.find((candidate) => candidate.id === draftSourceEntry.patternId)
      const draftTargetPattern = draft.patterns.find((candidate) => candidate.id === draftTargetEntry.patternId)
      if (draftSourcePattern) {
        draftSourcePattern.name = buildLanePatternName(fragment.name, nextInstrument.name)
      }
      if (draftTargetPattern) {
        draftTargetPattern.name = buildLanePatternName(fragment.name, sourceInstrument?.name ?? draftTargetEntry.name)
      }
    },
    inverse: (draft) => {
      const draftFragment = draft.fragments.find((candidate) => candidate.id === fragmentId)
      if (!draftFragment || draftFragment.kind !== 'piano-roll-bank') {
        return
      }

      const draftSourceEntry = draftFragment.entries.find((candidate): candidate is PianoRollFragmentEntry => candidate.type === 'piano-roll' && candidate.id === entryId)
      const draftTargetEntry = draftFragment.entries.find((candidate): candidate is PianoRollFragmentEntry => candidate.type === 'piano-roll' && candidate.id === targetEntry.id)
      if (!draftSourceEntry || !draftTargetEntry) {
        return
      }

      draftSourceEntry.instrumentId = sourceEntry.instrumentId
      draftSourceEntry.name = sourceEntry.name
      draftTargetEntry.instrumentId = targetEntry.instrumentId
      draftTargetEntry.name = targetEntry.name

      const draftSourcePattern = draft.patterns.find((candidate) => candidate.id === draftSourceEntry.patternId)
      const draftTargetPattern = draft.patterns.find((candidate) => candidate.id === draftTargetEntry.patternId)
      if (draftSourcePattern && sourcePattern) {
        draftSourcePattern.name = sourcePattern.name
      }
      if (draftTargetPattern && targetPattern) {
        draftTargetPattern.name = targetPattern.name
      }
    },
    desc: 'Swap Piano Roll Lane Instrument',
  })
}

function getDefaultCopyTargetEntryId(fragment: Fragment, currentEntryId: string) {
  return fragment.entries.find((candidate) => candidate.type === 'piano-roll' && candidate.id !== currentEntryId)?.id ?? ''
}

function getDefaultSwapInstrumentId(fragment: Fragment, currentInstrumentId: InstrumentId | null) {
  return fragment.entries.find((candidate): candidate is PianoRollFragmentEntry => candidate.type === 'piano-roll' && candidate.instrumentId !== currentInstrumentId)?.instrumentId ?? ''
}

function buildLanePatternName(fragmentName: string, instrumentName: string) {
  return `${fragmentName} · ${instrumentName}`
}

function updateEnvelopeEntry(fragmentId: string, entryId: string, patch: Partial<EnvelopeFragmentEntry>) {
  const store = useProjectStore.getState()
  const fragment = store.project.fragments.find((candidate) => candidate.id === fragmentId)
  const currentEntry = fragment?.entries.find((candidate): candidate is EnvelopeFragmentEntry => candidate.id === entryId && candidate.type === 'envelope')
  if (!currentEntry) {
    return
  }

  store.dispatch({
    op: ops.updateFragmentEntry(fragmentId as never, entryId as never, patch),
    inverse: ops.updateFragmentEntry(fragmentId as never, entryId as never, {
      targetInstrumentId: currentEntry.targetInstrumentId,
      target: currentEntry.target,
      name: currentEntry.name,
      points: currentEntry.points,
    }),
    desc: 'Update Envelope Entry',
  })
}

function addMixBus() {
  const store = useProjectStore.getState()
  const nextIndex = store.project.mixGraph.buses.length + 1
  const nextBus = {
    id: newId(),
    name: `Bus ${nextIndex}`,
    mixer: createDefaultInstrumentMixerState(),
  }

  store.dispatch({
    op: (draft) => {
      draft.mixGraph.buses.push(nextBus)
    },
    inverse: (draft) => {
      draft.mixGraph.buses = draft.mixGraph.buses.filter((bus) => bus.id !== nextBus.id)
    },
    desc: 'Add Mix Bus',
  })
}

function updateMixBus(busId: string, patch: { name?: string; mixer?: { volumeDb: number; pan: number; isMuted: boolean; outputBusId: string | null } }) {
  const store = useProjectStore.getState()
  const currentBus = store.project.mixGraph.buses.find((bus) => bus.id === busId)
  if (!currentBus) {
    return
  }

  store.dispatch({
    op: (draft) => {
      const draftBus = draft.mixGraph.buses.find((bus) => bus.id === busId)
      if (!draftBus) {
        return
      }

      if (typeof patch.name === 'string') {
        draftBus.name = patch.name
      }

      if (patch.mixer) {
        draftBus.mixer = patch.mixer
      }
    },
    inverse: (draft) => {
      const draftBus = draft.mixGraph.buses.find((bus) => bus.id === busId)
      if (!draftBus) {
        return
      }

      draftBus.name = currentBus.name
      draftBus.mixer = { ...currentBus.mixer }
    },
    desc: 'Update Mix Bus',
  })
}

function removeMixBus(busId: string) {
  const store = useProjectStore.getState()
  const currentBus = store.project.mixGraph.buses.find((bus) => bus.id === busId)
  if (!currentBus) {
    return
  }

  const affectedInstruments = store.project.instruments
    .filter((instrument) => instrument.mixer?.outputBusId === busId)
    .map((instrument) => instrument.id)
  const affectedBuses = store.project.mixGraph.buses
    .filter((bus) => bus.id !== busId && bus.mixer.outputBusId === busId)
    .map((bus) => bus.id)

  store.dispatch({
    op: (draft) => {
      draft.mixGraph.buses = draft.mixGraph.buses.filter((bus) => bus.id !== busId)
      draft.instruments.forEach((instrument) => {
        if (instrument.mixer?.outputBusId === busId) {
          instrument.mixer.outputBusId = null
        }
      })
      draft.mixGraph.buses.forEach((bus) => {
        if (bus.mixer.outputBusId === busId) {
          bus.mixer.outputBusId = null
        }
      })
    },
    inverse: (draft) => {
      draft.mixGraph.buses.push(currentBus)
      draft.instruments.forEach((instrument) => {
        if (affectedInstruments.includes(instrument.id) && instrument.mixer) {
          instrument.mixer.outputBusId = busId
        }
      })
      draft.mixGraph.buses.forEach((bus) => {
        if (affectedBuses.includes(bus.id)) {
          bus.mixer.outputBusId = busId
        }
      })
    },
    desc: 'Delete Mix Bus',
  })
}
