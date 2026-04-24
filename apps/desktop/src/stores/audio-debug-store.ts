export interface AudioDebugState {
  ready: boolean
  lastCommand: 'none' | 'play' | 'stop'
  lastPlayheadSample: number
  initAttempts: number
  lastError: string | null
}

const initialState: AudioDebugState = {
  ready: false,
  lastCommand: 'none',
  lastPlayheadSample: 0,
  initAttempts: 0,
  lastError: null,
}

let state: AudioDebugState = initialState
const listeners = new Set<() => void>()

export function getAudioDebugState() {
  return state
}

export function setAudioDebugState(partial: Partial<AudioDebugState>) {
  state = { ...state, ...partial }
  listeners.forEach((listener) => listener())
}

export function resetAudioDebugState() {
  state = initialState
  listeners.forEach((listener) => listener())
}

export function subscribeAudioDebug(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}