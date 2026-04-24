import { useProjectStore, useUIStore } from '@daw/store'
import type { FragmentEntry } from '@daw/project-model'
import { openPianoRollWindow } from './openPianoRollWindow'

export function openFragmentEntryWindow(entryId: string) {
  const project = useProjectStore.getState().project
  const entry = project.fragments.flatMap((fragment) => fragment.entries).find((candidate) => candidate.id === entryId)
  if (!entry) {
    return
  }

  if (entry.type === 'piano-roll') {
    openPianoRollWindow(entry.patternId)
    return
  }

  openAuxiliaryEntryWindow(entry)
}

function openAuxiliaryEntryWindow(entry: Exclude<FragmentEntry, { type: 'piano-roll' }>) {
  void window.electron?.openAuxWindow?.('fragment-entry', entry.id).then((opened) => {
    if (opened) {
      return
    }

    useUIStore.getState().set({ inspectorMode: 'fragment', selectedFragmentEntryId: entry.id })
  })
}