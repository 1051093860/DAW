import { useEffect } from 'react'
import { MenuBar } from './shell/MenuBar'
import { Toolbar } from './shell/Toolbar'
import { StatusBar } from './shell/StatusBar'
import { WorkspaceLayout } from './layout/WorkspaceLayout'
import { useProjectStore } from '@daw/store'
import { useTransportStore } from '@daw/store'
import { useUIStore } from '@daw/store'
import { serializeProject, deserializeProject, type PatternId } from '@daw/project-model'
import { useAudioEngine } from './hooks/useAudioEngine'
import { useWindowSync, type WindowMode } from './hooks/useWindowSync'
import { useState } from 'react'
import { PianoRollView, type PianoRollTool } from '@daw/piano-roll-editor'
import { FragmentEntryWindow } from './windows/FragmentEntryWindow'
import { InstrumentWindow } from './windows/InstrumentWindow'
import { hasDroppedFiles } from './utils/instrumentFiles'

function getWindowContext() {
  const params = new URLSearchParams(window.location.search)
  const windowParam = params.get('window')
  const mode: WindowMode = windowParam === 'piano-roll'
    ? 'piano-roll'
    : windowParam === 'fragment-entry'
      ? 'fragment-entry'
      : windowParam === 'instrument'
        ? 'instrument'
        : 'main'
  const patternId = params.get('patternId') as PatternId | null
  const entryId = params.get('entryId')
  const instrumentId = params.get('instrumentId')
  return { mode, patternId, entryId, instrumentId }
}

export function App() {
  const { mode, patternId, entryId, instrumentId } = getWindowContext()
  const { project, undo, redo, loadProject } = useProjectStore()
  const setUI = useUIStore((state) => state.set)
  const [pianoTool, setPianoTool] = useState<PianoRollTool>('pencil')
  const [snapDivision, setSnapDivision] = useState(0.25)
  const [quantizeVersion, setQuantizeVersion] = useState(0)

  const { sendProjectCommand } = useWindowSync(mode)
  useAudioEngine(mode === 'main')

  useEffect(() => {
    if (mode === 'piano-roll' && patternId) {
      setUI({ openPatternId: patternId, centerTab: 'piano-roll' })
      document.title = 'Piano Roll'
      return
    }

    if (mode === 'fragment-entry' && entryId) {
      document.title = 'Fragment Entry'
      return
    }

    if (mode === 'instrument' && instrumentId) {
      document.title = 'Instrument'
      return
    }

    document.title = 'DAW Host'
  }, [entryId, instrumentId, mode, patternId, setUI])

  useEffect(() => {
    if (mode !== 'main') {
      return
    }

    if (!window.electron) {
      console.warn('window.electron is not available - running in browser mode')
      return
    }
    
    const cleanup = window.electron.onMenuAction(async (channel) => {
      console.log('Menu action:', channel)
      
      switch (channel) {
        case 'file:new':
          window.location.reload()
          break
        
        case 'file:save':
          const json = serializeProject(project)
          await window.electron!.saveProjectFile(json)
          break
        
        case 'file:open':
          const content = await window.electron!.openProjectFile()
          if (content) {
            const loaded = deserializeProject(content)
            loadProject(loaded)
          }
          break
        
        case 'edit:undo':
          undo()
          break
        
        case 'edit:redo':
          redo()
          break
        
        case 'transport:toggle':
          useTransportStore.getState().toggle()
          break
      }
    })
    return cleanup
  }, [loadProject, mode, project, redo, undo])

  useEffect(() => {
    const preventFileNavigation = (event: DragEvent) => {
      if (!hasDroppedFiles(event)) {
        return
      }

      event.preventDefault()
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = 'copy'
      }
    }

    window.addEventListener('dragenter', preventFileNavigation, true)
    window.addEventListener('dragover', preventFileNavigation, true)
    window.addEventListener('drop', preventFileNavigation, true)

    return () => {
      window.removeEventListener('dragenter', preventFileNavigation, true)
      window.removeEventListener('dragover', preventFileNavigation, true)
      window.removeEventListener('drop', preventFileNavigation, true)
    }
  }, [])

  if (mode === 'piano-roll') {
    return (
      <div className="app-root">
        <div className="workspace">
          <main className="panel-center">
            <div className="panel-header piano-roll-header">
              <span className="panel-header-title">Piano Roll</span>
              <div className="piano-roll-tools">
                <button
                  className={`btn-tool ${pianoTool === 'select' ? 'active' : ''}`}
                  onClick={() => setPianoTool('select')}
                >
                  Select
                </button>
                <button
                  className={`btn-tool ${pianoTool === 'pencil' ? 'active' : ''}`}
                  onClick={() => setPianoTool('pencil')}
                >
                  Pencil
                </button>
                <button
                  className={`btn-tool ${pianoTool === 'erase' ? 'active' : ''}`}
                  onClick={() => setPianoTool('erase')}
                >
                  Erase
                </button>
                <select
                  className="select-tool"
                  value={snapDivision}
                  onChange={(e) => setSnapDivision(Number(e.target.value))}
                >
                  <option value={1}>Snap 1/1</option>
                  <option value={0.5}>Snap 1/2</option>
                  <option value={0.25}>Snap 1/4</option>
                  <option value={0.125}>Snap 1/8</option>
                  <option value={0.0625}>Snap 1/16</option>
                </select>
                <button className="btn-tool" onClick={() => setQuantizeVersion((v) => v + 1)}>
                  Quantize
                </button>
              </div>
            </div>
            <div className="editor-container">
              <PianoRollView
                patternId={patternId}
                dispatchProjectCommand={sendProjectCommand}
                tool={pianoTool}
                snapDivision={snapDivision}
                quantizeVersion={quantizeVersion}
              />
            </div>
          </main>
        </div>
      </div>
    )
  }

  if (mode === 'fragment-entry' && entryId) {
    return (
      <div className="app-root">
        <FragmentEntryWindow entryId={entryId} />
      </div>
    )
  }

  if (mode === 'instrument' && instrumentId) {
    return (
      <div className="app-root">
        <InstrumentWindow instrumentId={instrumentId} />
      </div>
    )
  }

  return (
    <div className="app-root">
      <MenuBar />
      <Toolbar />
      <WorkspaceLayout />
      <StatusBar />
    </div>
  )
}
