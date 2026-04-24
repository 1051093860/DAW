import { useEffect, useMemo, useState } from 'react'
import { createFragmentWithOptions, deleteFragment, duplicateFragment, useProjectStore, useUIStore } from '@daw/store'
import { ops, type Fragment, type FragmentId, type FragmentKind } from '@daw/project-model'
import { openFragmentEntryWindow } from '../utils/openFragmentEntryWindow'

const FRAGMENT_SWATCHES = ['#4a7c9e', '#3d8a63', '#8f5ea7', '#b57a3f', '#a84f63', '#5b73b7', '#cf5f52', '#5f9f92']

export function FragmentBrowser() {
  const project = useProjectStore((state) => state.project)
  const selectedFragmentId = useUIStore((state) => state.selectedFragmentId)
  const setUI = useUIStore((state) => state.set)
  const [isCreating, setIsCreating] = useState(false)
  const [draftKind, setDraftKind] = useState<FragmentKind>('piano-roll-bank')
  const [draftName, setDraftName] = useState('')
  const [draftLength, setDraftLength] = useState(8)
  const [renamingFragmentId, setRenamingFragmentId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [pendingDeleteFragmentId, setPendingDeleteFragmentId] = useState<string | null>(null)
  const [draggingFragmentId, setDraggingFragmentId] = useState<string | null>(null)
  const [dragOverState, setDragOverState] = useState<{ fragmentId: string; placement: 'before' | 'after' } | null>(null)
  const [contextMenu, setContextMenu] = useState<{ fragmentId: string; x: number; y: number } | null>(null)
  const placementCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const track of project.tracks) {
      for (const placement of track.placements) {
        counts.set(placement.fragmentId, (counts.get(placement.fragmentId) ?? 0) + 1)
      }
    }
    return counts
  }, [project.tracks])

  useEffect(() => {
    if (!contextMenu) {
      return
    }

    const closeMenu = () => setContextMenu(null)
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setContextMenu(null)
      }
    }

    window.addEventListener('pointerdown', closeMenu)
    window.addEventListener('blur', closeMenu)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('pointerdown', closeMenu)
      window.removeEventListener('blur', closeMenu)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [contextMenu])

  return (
    <div className="sidebar-scroll fragment-browser-shell">
      <div className="inspector-row fragment-toolbar-row">
        <div className="sidebar-section-title">Fragment Library</div>
        <div className="fragment-create-actions">
          <button className="fragment-create-button primary" onClick={() => setIsCreating((current) => !current)}>{isCreating ? 'Close' : 'New Fragment'}</button>
        </div>
      </div>
      {isCreating ? (
        <div className="fragment-create-panel">
          <label className="inspector-field">
            <span>Kind</span>
            <select value={draftKind} onChange={(event) => setDraftKind(event.target.value as FragmentKind)}>
              <option value="piano-roll-bank">Piano Roll Bank</option>
              <option value="strudel-livecoding">Strudel</option>
              <option value="envelope">Envelope</option>
            </select>
          </label>
          <label className="inspector-field">
            <span>Name</span>
            <input value={draftName} onChange={(event) => setDraftName(event.target.value)} placeholder="Optional name" />
          </label>
          <label className="inspector-field">
            <span>Length</span>
            <input type="number" min={1} value={draftLength} onChange={(event) => setDraftLength(Number(event.target.value) || 1)} />
          </label>
          <div className="fragment-create-actions">
            <button
              className="fragment-create-button primary"
              onClick={() => {
                handleCreateFragment({ kind: draftKind, name: draftName, lengthBeats: draftLength }, setUI)
                setDraftName('')
                setDraftLength(8)
                setDraftKind('piano-roll-bank')
                setIsCreating(false)
              }}
            >
              Create
            </button>
            <button className="fragment-create-button" onClick={() => setIsCreating(false)}>Cancel</button>
          </div>
        </div>
      ) : null}
      {project.fragments.map((fragment) => {
        const isSelected = fragment.id === selectedFragmentId
        const isDragging = draggingFragmentId === fragment.id
        const dragPlacement = dragOverState?.fragmentId === fragment.id ? dragOverState.placement : null
        const placementCount = placementCounts.get(fragment.id) ?? 0
        return (
          <div
            key={fragment.id}
            className={`fragment-card ${isSelected ? 'selected' : ''} ${isDragging ? 'dragging' : ''} ${dragPlacement === 'before' ? 'drag-over-before' : ''} ${dragPlacement === 'after' ? 'drag-over-after' : ''}`}
            draggable
            onDragStart={(event) => {
              event.dataTransfer.setData('application/x-daw-fragment', fragment.id)
              event.dataTransfer.effectAllowed = 'copyMove'
              setDraggingFragmentId(fragment.id)
              setDragOverState(null)
            }}
            onDragOver={(event) => {
              event.preventDefault()
              if (draggingFragmentId === null || draggingFragmentId === fragment.id) {
                return
              }

              const bounds = event.currentTarget.getBoundingClientRect()
              const placement = event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after'
              setDragOverState({ fragmentId: fragment.id, placement })
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                setDragOverState((current) => current?.fragmentId === fragment.id ? null : current)
              }
            }}
            onDrop={(event) => {
              event.preventDefault()
              const sourceId = event.dataTransfer.getData('application/x-daw-fragment')
              const placement = dragOverState?.fragmentId === fragment.id ? dragOverState.placement : 'after'
              moveFragment(sourceId, fragment.id, placement)
              setDragOverState(null)
              setDraggingFragmentId(null)
            }}
            onDragEnd={() => {
              setDraggingFragmentId(null)
              setDragOverState(null)
            }}
            onClick={() => {
              setUI({
                selectedFragmentId: fragment.id,
                selectedFragmentEntryId: fragment.entries[0]?.id ?? null,
                selectedPlacementId: null,
                inspectorMode: 'fragment',
              })
              setPendingDeleteFragmentId(null)
              setContextMenu(null)
            }}
            onDoubleClick={() => {
              const firstEntryId = fragment.entries[0]?.id
              if (!firstEntryId) {
                return
              }

              openFragmentEntryWindow(firstEntryId)
            }}
            onContextMenu={(event) => {
              event.preventDefault()
              setUI({
                selectedFragmentId: fragment.id,
                selectedFragmentEntryId: fragment.entries[0]?.id ?? null,
                selectedPlacementId: null,
                inspectorMode: 'fragment',
              })
              setPendingDeleteFragmentId(null)
              setContextMenu({ fragmentId: fragment.id, x: event.clientX, y: event.clientY })
            }}
          >
            <div className="fragment-card-header">
              <span className="fragment-card-color" style={{ backgroundColor: fragment.color }} />
              <div className="fragment-card-main">
                {renamingFragmentId === fragment.id ? (
                  <input
                    className="fragment-rename-input"
                    autoFocus
                    value={renameDraft}
                    onChange={(event) => setRenameDraft(event.target.value)}
                    onBlur={() => commitFragmentRename(fragment.id, renameDraft, setRenamingFragmentId)}
                    onClick={(event) => event.stopPropagation()}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        commitFragmentRename(fragment.id, renameDraft, setRenamingFragmentId)
                        return
                      }

                      if (event.key === 'Escape') {
                        setRenamingFragmentId(null)
                        setRenameDraft('')
                      }
                    }}
                  />
                ) : (
                  <div className="fragment-card-title">{fragment.name}</div>
                )}
                <div className="fragment-card-meta">{fragment.lengthBeats} beats · {formatFragmentShape(fragment)}</div>
                <div className="fragment-card-submeta">
                  <span>{placementCount} placement{placementCount === 1 ? '' : 's'}</span>
                  <span>{fragment.entries.length} lane{fragment.entries.length === 1 ? '' : 's'}</span>
                </div>
              </div>
              <div className="fragment-card-menu-hint">Right-click</div>
            </div>
            {pendingDeleteFragmentId === fragment.id ? (
              <div className="fragment-delete-warning">
                <span>Delete this fragment, its linked piano-roll data, and {placementCount} arrangement placement{placementCount === 1 ? '' : 's'}?</span>
                <button
                  className="fragment-card-action"
                  onClick={(event) => {
                    event.stopPropagation()
                    setPendingDeleteFragmentId(null)
                    setContextMenu(null)
                  }}
                >
                  Cancel
                </button>
              </div>
            ) : null}
          </div>
        )
      })}
      {contextMenu ? (
        <div
          className="fragment-context-menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          {(() => {
            const fragment = project.fragments.find((candidate) => candidate.id === contextMenu.fragmentId)
            if (!fragment) {
              return null
            }

            const placementCount = placementCounts.get(fragment.id) ?? 0
            return (
              <>
                <button
                  className="fragment-context-menu-item"
                  onClick={() => {
                    const firstEntryId = fragment.entries[0]?.id
                    if (firstEntryId) {
                      selectFragmentEntry(fragment.id, firstEntryId, setUI)
                      openFragmentEntryWindow(firstEntryId)
                    }
                    setContextMenu(null)
                  }}
                >
                  Open Default Editor
                </button>
                <button
                  className="fragment-context-menu-item"
                  onClick={() => {
                    setPendingDeleteFragmentId(null)
                    setRenamingFragmentId(fragment.id)
                    setRenameDraft(fragment.name)
                    setContextMenu(null)
                  }}
                >
                  Rename
                </button>
                <button
                  className="fragment-context-menu-item"
                  onClick={() => {
                    cycleFragmentColor(fragment)
                    setContextMenu(null)
                  }}
                >
                  Cycle Color
                </button>
                <button
                  className="fragment-context-menu-item"
                  onClick={() => {
                    const duplicated = duplicateFragment(fragment.id)
                    if (duplicated) {
                      setUI({
                        selectedFragmentId: duplicated.id,
                        selectedFragmentEntryId: duplicated.entries[0]?.id ?? null,
                        selectedPlacementId: null,
                        inspectorMode: 'fragment',
                      })
                    }
                    setPendingDeleteFragmentId(null)
                    setContextMenu(null)
                  }}
                >
                  Duplicate
                </button>
                <div className="fragment-context-menu-separator" />
                <button
                  className="fragment-context-menu-item danger"
                  onClick={() => {
                    if (pendingDeleteFragmentId !== fragment.id) {
                      setPendingDeleteFragmentId(fragment.id)
                      setContextMenu(null)
                      return
                    }

                    if (!deleteFragment(fragment.id)) {
                      return
                    }

                    setPendingDeleteFragmentId(null)
                    setContextMenu(null)
                    if (selectedFragmentId === fragment.id) {
                      const fallback = project.fragments.find((candidate) => candidate.id !== fragment.id) ?? null
                      setUI({
                        selectedFragmentId: fallback?.id ?? null,
                        selectedFragmentEntryId: fallback?.entries[0]?.id ?? null,
                        selectedPlacementId: null,
                      })
                    }
                  }}
                >
                  Delete Fragment ({placementCount} placements)
                </button>
              </>
            )
          })()}
        </div>
      ) : null}
    </div>
  )
}

function selectFragmentEntry(fragmentId: FragmentId, entryId: string, setUI: ReturnType<typeof useUIStore.getState>['set']) {
  setUI({
    selectedFragmentId: fragmentId,
    selectedFragmentEntryId: entryId as never,
    selectedPlacementId: null,
    inspectorMode: 'fragment',
  })
}

function formatFragmentShape(fragment: Fragment) {
  if (fragment.kind === 'piano-roll-bank') {
    return `${fragment.entries.length} piano rolls`
  }

  if (fragment.kind === 'strudel-livecoding') {
    return 'single strudel entry'
  }

  return 'single envelope curve'
}

function handleCreateFragment(options: { kind: FragmentKind; name?: string; lengthBeats?: number }, setUI: ReturnType<typeof useUIStore.getState>['set']) {
  const fragment = createFragmentWithOptions(options)
  setUI({
    selectedFragmentId: fragment.id,
    selectedFragmentEntryId: fragment.entries[0]?.id ?? null,
    selectedPlacementId: null,
    inspectorMode: 'fragment',
  })
}

function commitFragmentRename(
  fragmentId: string,
  nextName: string,
  setRenamingFragmentId: (value: string | null) => void
) {
  const store = useProjectStore.getState()
  const fragment = store.project.fragments.find((candidate) => candidate.id === fragmentId)
  const trimmedName = nextName.trim()

  setRenamingFragmentId(null)
  if (!fragment || !trimmedName || trimmedName === fragment.name) {
    return
  }

  store.dispatch({
    op: ops.updateFragment(fragment.id, { name: trimmedName }),
    inverse: ops.updateFragment(fragment.id, { name: fragment.name }),
    desc: 'Rename Fragment',
  })
}

function cycleFragmentColor(fragment: Fragment) {
  const currentIndex = FRAGMENT_SWATCHES.indexOf(fragment.color)
  const nextColor = FRAGMENT_SWATCHES[(currentIndex + 1 + FRAGMENT_SWATCHES.length) % FRAGMENT_SWATCHES.length]!
  if (nextColor === fragment.color) {
    return
  }

  useProjectStore.getState().dispatch({
    op: ops.updateFragment(fragment.id, { color: nextColor }),
    inverse: ops.updateFragment(fragment.id, { color: fragment.color }),
    desc: 'Change Fragment Color',
  })
}

function moveFragment(sourceFragmentId: string, targetFragmentId: string, placement: 'before' | 'after') {
  if (!sourceFragmentId || sourceFragmentId === targetFragmentId) {
    return
  }

  const store = useProjectStore.getState()
  const fragments = store.project.fragments
  const sourceIndex = fragments.findIndex((fragment) => fragment.id === sourceFragmentId)
  const targetIndex = fragments.findIndex((fragment) => fragment.id === targetFragmentId)
  if (sourceIndex < 0 || targetIndex < 0) {
    return
  }

  const nextIndex = placement === 'after'
    ? (sourceIndex < targetIndex ? targetIndex : targetIndex + 1)
    : (sourceIndex < targetIndex ? targetIndex - 1 : targetIndex)
  if (nextIndex === sourceIndex) {
    return
  }

  store.dispatch({
    op: ops.moveFragment(sourceFragmentId as FragmentId, nextIndex),
    inverse: ops.moveFragment(sourceFragmentId as FragmentId, sourceIndex),
    desc: 'Reorder Fragments',
  })
}