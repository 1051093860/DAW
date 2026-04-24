import { useUIStore } from '@daw/store'
import { importInstrumentFromFile } from '../utils/instrumentFiles'
import { openInstrumentWindow } from '../utils/openInstrumentWindow'

export function MenuBar() {
  const setUI = useUIStore((state) => state.set)

  const importVst = async () => {
    const pluginPath = await window.electron?.selectVstPluginFile?.()
    if (!pluginPath) {
      return
    }

    const nextInstrument = importInstrumentFromFile(pluginPath)
    if (nextInstrument) {
      openInstrumentWindow(nextInstrument.id)
    }
  }

  return (
    <div className="menu-bar">
      <div className="menu-bar-title">DAW Host</div>
      <div className="menu-strip">
        <button className="menu-strip-button" onClick={() => setUI({ inspectorMode: 'settings' })}>Settings</button>
        <button className="menu-strip-button" onClick={() => setUI({ inspectorMode: 'midi' })}>MIDI I/O</button>
        <button className="menu-strip-button" onClick={() => void importVst()}>Import VST</button>
        <button className="menu-strip-button" onClick={() => setUI({ inspectorMode: 'instruments' })}>Instruments</button>
      </div>
    </div>
  )
}
