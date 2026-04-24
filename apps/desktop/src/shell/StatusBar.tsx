import { useSyncExternalStore } from 'react'
import { useTransportStore, useProjectStore } from '@daw/store'
import { getAudioDebugState, subscribeAudioDebug } from '../stores/audio-debug-store'

export function StatusBar() {
  const { playheadBeat, bpm, mode, isPlaying } = useTransportStore()
  const { project } = useProjectStore()
  const { ready, lastCommand, lastPlayheadSample, initAttempts, lastError } = useSyncExternalStore(
    subscribeAudioDebug,
    getAudioDebugState,
    getAudioDebugState
  )

  return (
    <div className="status-bar">
      <span>BPM: {bpm}</span>
      <span>Beat: {playheadBeat.toFixed(2)}</span>
      <span>Mode: {mode}{isPlaying ? ' live' : ''}</span>
      <span>Tracks: {project.tracks.length}</span>
      <span>Audio: {ready ? 'ready' : 'down'}</span>
      <span>Cmd: {lastCommand}</span>
      <span>Sample: {lastPlayheadSample}</span>
      <span>Init: {initAttempts}</span>
      {lastError ? <span>Error: {lastError}</span> : null}
    </div>
  )
}
