import { useTransportStore } from '@daw/store'

export function Toolbar() {
  const { isPlaying, mode, playArrangement, pause, stop } = useTransportStore()

  return (
    <div className="toolbar">
      <button onClick={playArrangement} className="btn-transport">
        {mode === 'arrangement' && isPlaying ? 'Playing' : 'Play'}
      </button>
      <button onClick={pause} className="btn-transport">
        Pause
      </button>
      <button onClick={stop} className="btn-transport">
        Stop
      </button>
    </div>
  )
}
