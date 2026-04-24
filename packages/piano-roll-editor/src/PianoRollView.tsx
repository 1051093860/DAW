import { useEffect, useRef } from 'react'
import { PianoRollApp, type PianoRollTool, type PitchNameProvider } from './PianoRollApp'
import { useProjectStore, useUIStore } from '@daw/store'
import type { ProjectCommand } from '@daw/store'
import type { PatternId } from '@daw/shared-types'

interface PianoRollViewProps {
  patternId?: string | null
  dispatchProjectCommand?: (command: ProjectCommand) => void
  tool?: PianoRollTool
  snapDivision?: number
  quantizeVersion?: number
  pitchNameProvider?: PitchNameProvider
}

export function PianoRollView({
  patternId,
  dispatchProjectCommand,
  tool = 'pencil',
  snapDivision = 0.25,
  quantizeVersion = 0,
  pitchNameProvider,
}: PianoRollViewProps) {
  const wrapperRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const appRef = useRef<PianoRollApp | null>(null)
  const dispatchCommandRef = useRef(dispatchProjectCommand)
  const selectedPatternId = useUIStore((s) => s.openPatternId)
  const openPatternId = (patternId as PatternId | null) ?? selectedPatternId

  useEffect(() => {
    dispatchCommandRef.current = dispatchProjectCommand
  }, [dispatchProjectCommand])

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
    if (!openPatternId || !canvasRef.current) return

    let disposed = false
    const app = new PianoRollApp(
      canvasRef.current,
      openPatternId,
      (command) => {
        dispatchCommandRef.current?.(command)
      },
      pitchNameProvider
    )
    appRef.current = app
    app.setSnapDivision(snapDivision)
    app.init().then(() => {
      if (disposed) {
        return
      }

      app.setTool(tool)
      app.start()
    })

    const unsub = useProjectStore.subscribe((state) => {
      const pattern = state.project.patterns.find((p) => p.id === openPatternId)
      if (pattern) app.syncPattern(pattern)
    })

    return () => {
      disposed = true
      unsub()
      app.destroy()
      appRef.current = null
    }
  }, [openPatternId, pitchNameProvider])

  useEffect(() => {
    appRef.current?.setTool(tool)
  }, [tool])

  useEffect(() => {
    appRef.current?.setSnapDivision(snapDivision)
  }, [snapDivision])

  useEffect(() => {
    if (!appRef.current) {
      return
    }

    appRef.current.quantizeToGrid()
  }, [quantizeVersion])

  if (!openPatternId) {
    return <div style={{ padding: 20, color: '#999' }}>No pattern selected</div>
  }

  return (
    <div className="piano-roll-shell" ref={wrapperRef}>
      <canvas ref={canvasRef} className="piano-roll-canvas" />
    </div>
  )
}
