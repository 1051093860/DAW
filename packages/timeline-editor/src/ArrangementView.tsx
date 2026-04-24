import { useEffect, useRef, useState } from 'react'
import { ArrangementApp } from './ArrangementApp'
import { useProjectStore } from '@daw/store'
import type { Track } from '@daw/project-model'

interface ArrangementViewProps {
  onOpenFragmentEntry?: (entryId: string) => void
}

export function ArrangementView({ onOpenFragmentEntry }: ArrangementViewProps) {
  const wrapperRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const appRef = useRef<ArrangementApp | null>(null)
  const openFragmentEntryRef = useRef(onOpenFragmentEntry)
  const [renamingTrack, setRenamingTrack] = useState<null | { trackId: Track['id']; name: string; x: number; y: number; width: number; height: number }>(null)

  useEffect(() => {
    openFragmentEntryRef.current = onOpenFragmentEntry
  }, [onOpenFragmentEntry])

  useEffect(() => {
    const element = wrapperRef.current
    if (!element) {
      return
    }

    const observer = new ResizeObserver(() => {
      appRef.current?.refreshViewport()
    })
    observer.observe(element)

    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const app = new ArrangementApp(
      canvasRef.current!,
      (entryId) => {
        openFragmentEntryRef.current?.(entryId)
      },
      (track, bounds) => {
        setRenamingTrack({
          trackId: track.id,
          name: track.name,
          ...bounds,
        })
      }
    )
    appRef.current = app
    app.init().then(() => app.start())
    
    // Subscribe to project changes
    const unsub = useProjectStore.subscribe((state) => {
      app.syncProject(state.project)
    })
    
    return () => {
      unsub()
      app.destroy()
    }
  }, [])

  const commitRename = () => {
    if (!renamingTrack) {
      return
    }

    appRef.current?.commitTrackRename(renamingTrack.trackId, renamingTrack.name)
    setRenamingTrack(null)
  }

  return (
    <div
      className="piano-roll-shell"
      ref={wrapperRef}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('application/x-daw-fragment')) {
          event.preventDefault()
          event.dataTransfer.dropEffect = 'copy'
        }
      }}
      onDrop={(event) => {
        const fragmentId = event.dataTransfer.getData('application/x-daw-fragment')
        if (!fragmentId) {
          return
        }

        event.preventDefault()
        appRef.current?.createPlacementFromFragment(fragmentId, event.clientX, event.clientY)
      }}
    >
      <canvas
        ref={canvasRef}
        style={{ width: '100%', height: '100%', display: 'block' }}
      />
      {renamingTrack ? (
        <input
          className="track-rename-input"
          autoFocus
          value={renamingTrack.name}
          onChange={(event) => setRenamingTrack((current) => current ? { ...current, name: event.target.value } : current)}
          onBlur={commitRename}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              commitRename()
              return
            }

            if (event.key === 'Escape') {
              setRenamingTrack(null)
            }
          }}
          style={{
            left: `${renamingTrack.x}px`,
            top: `${renamingTrack.y}px`,
            width: `${renamingTrack.width}px`,
            height: `${renamingTrack.height}px`,
          }}
        />
      ) : null}
    </div>
  )
}
