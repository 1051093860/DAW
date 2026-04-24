import { useProjectStore, useUIStore } from '@daw/store'

export function openInstrumentWindow(instrumentId: string) {
  const instrument = useProjectStore.getState().project.instruments.find((candidate) => candidate.id === instrumentId)
  if (!instrument) {
    return
  }

  void window.electron?.openAuxWindow?.('instrument', instrument.id).then((opened) => {
    if (opened) {
      return
    }

    useUIStore.getState().set({ inspectorMode: 'instruments', selectedInstrumentId: instrument.id })
  })
}