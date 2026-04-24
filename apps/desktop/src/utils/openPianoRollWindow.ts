import { useUIStore } from '@daw/store'
import type { PatternId } from '@daw/project-model'

export function openPianoRollWindow(patternId: string) {
  void window.electron?.openAuxWindow?.('piano-roll', patternId).then((opened) => {
    if (opened) {
      return
    }

    useUIStore.getState().set({
      openPatternId: patternId as PatternId,
      centerTab: 'piano-roll',
    })
  })
}