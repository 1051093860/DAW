import { create } from 'zustand'

interface TransportStore {
  mode: 'stopped' | 'arrangement' | 'audition' | 'scrub'
  isPlaying: boolean
  playheadBeat: number
  bpm: number
  toggle: () => void
  pause: () => void
  stop: () => void
  setPlayhead: (beat: number) => void
  playArrangement: () => void
  startAudition: () => void
  stopAudition: () => void
  previewScrub: (beat: number) => void
  endScrub: () => void
  setBpm: (bpm: number) => void
}

export const useTransportStore = create<TransportStore>((set) => ({
  mode: 'stopped',
  isPlaying: false,
  playheadBeat: 0,
  bpm: 120,
  
  toggle: () => set((s) => s.mode === 'arrangement' && s.isPlaying
    ? { isPlaying: false, mode: 'stopped' }
    : { isPlaying: true, mode: 'arrangement' }),
  pause: () => set((state) => state.isPlaying ? { isPlaying: false, mode: 'stopped' } : state),
  stop: () => set({ isPlaying: false, playheadBeat: 0, mode: 'stopped' }),
  setPlayhead: (beat) => set({ playheadBeat: beat }),
  playArrangement: () => set({ isPlaying: true, mode: 'arrangement' }),
  startAudition: () => set({ isPlaying: true, mode: 'audition' }),
  stopAudition: () => set((state) => state.mode === 'audition' ? { isPlaying: false, mode: 'stopped' } : state),
  previewScrub: (beat) => set((state) => state.mode === 'arrangement' && state.isPlaying ? { playheadBeat: beat } : { isPlaying: false, playheadBeat: beat, mode: 'scrub' }),
  endScrub: () => set((state) => state.mode === 'scrub' ? { mode: 'stopped' } : state),
  setBpm: (bpm) => set({ bpm }),
}))
