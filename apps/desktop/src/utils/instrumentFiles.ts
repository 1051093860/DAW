import { newId, type InstrumentId } from '@daw/shared-types'
import { createDefaultInstrumentMixerState, createDefaultSamplerInstrumentConfig, inferPluginFormatFromPath, ops } from '@daw/project-model'
import { useProjectStore, useUIStore } from '@daw/store'

type InstrumentFileKind = 'sampler' | 'vst3' | null

export function hasDroppedFiles(event: DragEvent | React.DragEvent<HTMLElement>) {
  const transfer = event.dataTransfer
  if (!transfer) {
    return false
  }

  if (transfer.files.length > 0) {
    return true
  }

  return Array.from(transfer.types).includes('Files')
}

export async function getDroppedFilePath(event: DragEvent | React.DragEvent<HTMLElement>) {
  const transfer = event.dataTransfer
  if (!transfer) {
    return null
  }

  const file = transfer.files.item(0) as (File & { path?: string }) | null
  if (file?.path) {
    return file.path
  }

  if (file) {
    const preloadPath = window.electron?.getPathForFile?.(file)
    if (preloadPath) {
      return preloadPath
    }
  }

  const itemFile = transfer.items.length > 0
    ? transfer.items[0]?.getAsFile() as (File & { path?: string }) | null
    : null
  if (itemFile?.path) {
    return itemFile.path
  }

  if (itemFile) {
    const preloadPath = window.electron?.getPathForFile?.(itemFile)
    if (preloadPath) {
      return preloadPath
    }
  }

  const uriList = transfer.getData('text/uri-list')
  const fromUriList = extractFilePathFromText(uriList)
  if (fromUriList) {
    return fromUriList
  }

  const plainText = transfer.getData('text/plain')
  const fromPlainText = extractFilePathFromText(plainText)
  if (fromPlainText) {
    return fromPlainText
  }

  return null
}

export function classifyInstrumentFile(filePath: string): InstrumentFileKind {
  if (/\.sf2$/i.test(filePath)) {
    return 'sampler'
  }

  if (/\.vst3$/i.test(filePath)) {
    return 'vst3'
  }

  return null
}

export function importInstrumentFromFile(filePath: string) {
  const kind = classifyInstrumentFile(filePath)
  if (!kind) {
    return null
  }

  if (kind === 'sampler') {
    return createSamplerInstrumentFromSoundFont(filePath)
  }

  return createVstInstrumentFromPlugin(filePath)
}

export function applyInstrumentFileToExistingInstrument(instrumentId: InstrumentId, filePath: string) {
  const project = useProjectStore.getState().project
  const instrument = project.instruments.find((candidate) => candidate.id === instrumentId)
  if (!instrument) {
    return { ok: false, reason: 'Instrument not found.' }
  }

  const kind = classifyInstrumentFile(filePath)
  if (!kind) {
    return { ok: false, reason: 'Only .sf2 and x64 .vst3 files are supported.' }
  }

  if (kind === 'sampler') {
    if (instrument.kind !== 'sampler') {
      return { ok: false, reason: 'Drop .sf2 files onto sampler instruments only.' }
    }

    const nextSampler = {
      ...createDefaultSamplerInstrumentConfig(),
      ...(instrument.sampler ?? {}),
      soundFontPath: filePath,
    }

    updateInstrument(instrumentId, { sampler: nextSampler })
    return { ok: true, instrumentId }
  }

  if (instrument.kind !== 'vst') {
    return { ok: false, reason: 'Drop VST plugin files onto VST instruments only.' }
  }

  updateInstrument(instrumentId, {
    pluginPath: filePath,
    pluginFormat: inferPluginFormatFromPath(filePath),
    pluginStorage: null,
    name: buildInstrumentDisplayName(filePath, 'Imported VST'),
  })
  return { ok: true, instrumentId }
}

function createSamplerInstrumentFromSoundFont(filePath: string) {
  const instrument = {
    id: newId<InstrumentId>(),
    name: buildInstrumentDisplayName(filePath, 'SoundFont Sampler'),
    kind: 'sampler' as const,
    uiHost: 'electron' as const,
    mixer: createDefaultInstrumentMixerState(),
    sampler: {
      ...createDefaultSamplerInstrumentConfig(),
      soundFontPath: filePath,
    },
  }

  useProjectStore.getState().dispatch({
    op: ops.addInstrument(instrument),
    inverse: ops.removeInstrument(instrument.id),
    desc: 'Import SoundFont Instrument',
  })
  useUIStore.getState().set({ selectedInstrumentId: instrument.id, inspectorMode: 'instruments' })
  return instrument
}

function createVstInstrumentFromPlugin(filePath: string) {
  const instrument = {
    id: newId<InstrumentId>(),
    name: buildInstrumentDisplayName(filePath, 'Imported VST'),
    kind: 'vst' as const,
    uiHost: 'native' as const,
    mixer: createDefaultInstrumentMixerState(),
    pluginPath: filePath,
    pluginFormat: inferPluginFormatFromPath(filePath),
    pluginStorage: null,
  }

  useProjectStore.getState().dispatch({
    op: ops.addInstrument(instrument),
    inverse: ops.removeInstrument(instrument.id),
    desc: 'Import VST',
  })
  useUIStore.getState().set({ selectedInstrumentId: instrument.id, inspectorMode: 'instruments' })
  return instrument
}

function updateInstrument(instrumentId: InstrumentId, patch: { name?: string; pluginPath?: string; pluginFormat?: ReturnType<typeof inferPluginFormatFromPath>; pluginStorage?: string | null; sampler?: ReturnType<typeof createDefaultSamplerInstrumentConfig> | null }) {
  const current = useProjectStore.getState().project.instruments.find((instrument) => instrument.id === instrumentId)
  if (!current) {
    return
  }

  const inversePatch = Object.fromEntries(Object.keys(patch).map((key) => [
    key,
    key === 'sampler'
      ? current.sampler ? { ...current.sampler } : null
      : current[key as keyof typeof current],
  ]))

  useProjectStore.getState().dispatch({
    op: ops.updateInstrument(instrumentId, patch),
    inverse: ops.updateInstrument(instrumentId, inversePatch),
    desc: 'Update Instrument',
  })
}

function buildInstrumentDisplayName(filePath: string, fallback: string) {
  return filePath.split(/[\\/]/).pop()?.replace(/\.(sf2|dll|vst3)$/i, '') || fallback
}

function extractFilePathFromText(rawText: string) {
  const candidate = rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !line.startsWith('#'))

  if (!candidate) {
    return null
  }

  if (/^(?:[a-zA-Z]:\\|\\\\)/.test(candidate)) {
    return candidate
  }

  if (!candidate.startsWith('file://')) {
    return null
  }

  try {
    const url = new URL(candidate)
    let pathname = decodeURIComponent(url.pathname)
    if (/^\/[A-Za-z]:/.test(pathname)) {
      pathname = pathname.slice(1)
    }
    return pathname || null
  } catch {
    return null
  }
}
