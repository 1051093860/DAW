import { useEffect, useMemo, useRef, useState } from 'react'
import CodeMirror from '@uiw/react-codemirror'
import { javascript } from '@codemirror/lang-javascript'
import { oneDark } from '@codemirror/theme-one-dark'
import { PianoRollView } from '@daw/piano-roll-editor'
import { ops, type EnvelopeFragmentEntry, type StrudelLiveCodingEntry } from '@daw/project-model'
import { useProjectStore } from '@daw/store'
import { useWindowSync } from '../hooks/useWindowSync'

interface FragmentEntryWindowProps {
  entryId: string
}

export function FragmentEntryWindow({ entryId }: FragmentEntryWindowProps) {
  const { sendProjectCommand } = useWindowSync('fragment-entry')
  const project = useProjectStore((state) => state.project)
  const fragment = project.fragments.find((candidate) => candidate.entries.some((entry) => entry.id === entryId)) ?? null
  const entry = fragment?.entries.find((candidate) => candidate.id === entryId) ?? null

  if (!fragment || !entry) {
    return <div className="entry-window-shell"><div className="panel-header">Fragment Entry</div><div className="entry-window-empty">Entry not found.</div></div>
  }

  if (entry.type === 'piano-roll') {
    return (
      <div className="entry-window-shell">
        <div className="panel-header">{fragment.name} · Piano Roll · {entry.name}</div>
        <div className="editor-container">
          <PianoRollView patternId={entry.patternId} dispatchProjectCommand={sendProjectCommand} />
        </div>
      </div>
    )
  }

  if (entry.type === 'strudel-livecoding') {
    return <LiveCodingEntryWindow fragmentId={fragment.id} entryId={entry.id} title={`${fragment.name} · Strudel`} code={entry.code} />
  }

  return <EnvelopeEntryWindow fragmentId={fragment.id} entry={entry} title={`${fragment.name} · Envelope`} />
}

function LiveCodingEntryWindow({ fragmentId, entryId, title, code }: { fragmentId: string; entryId: string; title: string; code: string }) {
  const [value, setValue] = useState(code)

  useEffect(() => {
    setValue(code)
  }, [code])

  return (
    <div className="entry-window-shell">
      <div className="panel-header">{title}</div>
      <div className="entry-window-code">
        <CodeMirror
          value={value}
          height="100%"
          theme={oneDark}
          extensions={[javascript()]}
          onChange={(nextValue) => {
            const previousCode = useProjectStore.getState().project.fragments
              .find((fragment) => fragment.id === fragmentId)
              ?.entries.find((entry): entry is StrudelLiveCodingEntry => entry.id === entryId && entry.type === 'strudel-livecoding')?.code ?? ''
            setValue(nextValue)
            useProjectStore.getState().dispatch({
              op: ops.updateFragmentEntry(fragmentId as never, entryId as never, { code: nextValue } as never),
              inverse: ops.updateFragmentEntry(fragmentId as never, entryId as never, { code: previousCode } as never),
              desc: 'Edit Strudel Entry',
            })
          }}
        />
      </div>
    </div>
  )
}

function EnvelopeEntryWindow({ fragmentId, entry, title }: { fragmentId: string; entry: EnvelopeFragmentEntry; title: string }) {
  const svgRef = useRef<SVGSVGElement>(null)
  const [dragIndex, setDragIndex] = useState<number | null>(null)
  const points = useMemo(() => [...entry.points].sort((left, right) => left.x - right.x), [entry.points])

  useEffect(() => {
    if (dragIndex === null) {
      return
    }

    const onMove = (event: PointerEvent) => {
      const rect = svgRef.current?.getBoundingClientRect()
      if (!rect) {
        return
      }

      const nextPoint = {
        x: clamp((event.clientX - rect.left) / rect.width, 0, 1),
        y: clamp(1 - (event.clientY - rect.top) / rect.height, 0, 1),
      }
      const nextPoints = points.map((point, index) => (index === dragIndex ? nextPoint : point)).sort((left, right) => left.x - right.x)
      persistEnvelope(fragmentId, entry.id, nextPoints)
    }

    const onUp = () => setDragIndex(null)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp, { once: true })
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
  }, [dragIndex, entry.id, fragmentId, points])

  return (
    <div className="entry-window-shell">
      <div className="panel-header">{title}</div>
      <div className="envelope-window">
        <svg
          ref={svgRef}
          className="envelope-editor"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          onDoubleClick={(event) => {
            const rect = svgRef.current?.getBoundingClientRect()
            if (!rect) {
              return
            }

            const nextPoints = [...points, {
              x: clamp((event.clientX - rect.left) / rect.width, 0, 1),
              y: clamp(1 - (event.clientY - rect.top) / rect.height, 0, 1),
            }].sort((left, right) => left.x - right.x)
            persistEnvelope(fragmentId, entry.id, nextPoints)
          }}
        >
          <defs>
            <pattern id="grid" width="12.5" height="12.5" patternUnits="userSpaceOnUse">
              <path d="M 12.5 0 L 0 0 0 12.5" fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="0.4" />
            </pattern>
          </defs>
          <rect width="100" height="100" fill="url(#grid)" />
          <polyline
            fill="none"
            stroke="#8ec9f3"
            strokeWidth="1.8"
            points={points.map((point) => `${point.x * 100},${100 - point.y * 100}`).join(' ')}
          />
          {points.map((point, index) => (
            <circle
              key={`${point.x}-${point.y}-${index}`}
              cx={point.x * 100}
              cy={100 - point.y * 100}
              r="2.6"
              fill="#eef8ff"
              stroke="#173244"
              strokeWidth="0.8"
              onPointerDown={() => setDragIndex(index)}
              onContextMenu={(event) => {
                event.preventDefault()
                if (points.length <= 2) {
                  return
                }
                persistEnvelope(fragmentId, entry.id, points.filter((_, pointIndex) => pointIndex !== index))
              }}
            />
          ))}
        </svg>
        <div className="inspector-note">Double-click to add a point. Right-click a point to remove it.</div>
      </div>
    </div>
  )
}

function persistEnvelope(fragmentId: string, entryId: string, points: EnvelopeFragmentEntry['points']) {
  const previousEntry = useProjectStore.getState().project.fragments
    .find((fragment) => fragment.id === fragmentId)
    ?.entries.find((entry): entry is EnvelopeFragmentEntry => entry.id === entryId && entry.type === 'envelope')
  if (!previousEntry) {
    return
  }

  useProjectStore.getState().dispatch({
    op: ops.updateFragmentEntry(fragmentId as never, entryId as never, { points } as never),
    inverse: ops.updateFragmentEntry(fragmentId as never, entryId as never, { points: previousEntry.points } as never),
    desc: 'Edit Envelope Entry',
  })
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value))
}