import { create } from 'zustand'
import type { ClipId, FragmentEntryId, FragmentId, InstrumentId, PatternId } from '@daw/shared-types'

export type InspectorMode = 'fragment' | 'settings' | 'midi' | 'instruments'

interface UIStore {
  // Arrangement
  arrangementZoom: number      // px per beat, default 40
  arrangementScrollX: number   // beats
  arrangementScrollY: number   // px
  selectedClipIds: Set<ClipId>
  selectedPlacementId: ClipId | null
  selectedFragmentId: FragmentId | null
  selectedFragmentEntryId: FragmentEntryId | null
  selectedInstrumentId: InstrumentId | null
  inspectorMode: InspectorMode
  
  // Piano Roll
  openPatternId: PatternId | null
  pianoRollZoom: number
  pianoRollZoomY: number
  pianoRollScrollX: number
  pianoRollScrollPitch: number
  
  // View switching
  centerTab: 'arrangement' | 'piano-roll'
  
  // Setters
  set: (patch: Partial<Omit<UIStore, 'set'>>) => void
}

export const useUIStore = create<UIStore>((set) => ({
  arrangementZoom: 40,
  arrangementScrollX: 0,
  arrangementScrollY: 0,
  selectedClipIds: new Set(),
  selectedPlacementId: null,
  selectedFragmentId: null,
  selectedFragmentEntryId: null,
  selectedInstrumentId: null,
  inspectorMode: 'fragment',
  openPatternId: null,
  pianoRollZoom: 60,
  pianoRollZoomY: 12,
  pianoRollScrollX: 0,
  pianoRollScrollPitch: 48,
  centerTab: 'arrangement',
  set: (patch) => set(patch),
}))
