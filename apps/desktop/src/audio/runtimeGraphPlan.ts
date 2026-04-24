import type { Project } from '@daw/project-model'
import { instrumentLaneNodeId, instrumentMixerNodeId } from '@daw/engine-api'

export function buildProjectRuntimeGraphPlan(project: Project) {
  const nodes: Array<{ id: string; name: string; kind: string; inputs: string[]; outputs: string[] }> = []
  const slots: Array<{ id: string; ownerNodeId: string; direction: string; signalType: string; channelLayout: string | null }> = []
  const edges: Array<{ fromSlotId: string; toSlotId: string; signalType: string; gainDb: number | null; isEnabled: boolean | null }> = []
  const instrumentLanes: Array<{ id: string; order: number; instrumentNodeId: string; noteInputSlotId: string; audioOutputSlotId: string }> = []
  const busIds = new Set<string>(project.mixGraph.buses.map((bus) => bus.id))

  project.instruments.forEach((instrument, order) => {
    const instrumentNodeId = instrumentLaneNodeId(instrument.id)
    const noteInputSlotId = `lane:${instrument.id}:note-in`
    const audioOutputSlotId = `lane:${instrument.id}:audio-out`
    const mixerNodeId = instrumentMixerNodeId(instrument.id)
    const mixerInputSlotId = `lane:${instrument.id}:mixer:audio-in`
    const mixerOutputSlotId = `lane:${instrument.id}:mixer:audio-out`

    nodes.push({
      id: instrumentNodeId,
      name: instrument.name,
      kind: 'instrument-device',
      inputs: [noteInputSlotId],
      outputs: [audioOutputSlotId],
    })
    nodes.push({
      id: mixerNodeId,
      name: `${instrument.name} Mixer`,
      kind: 'mixer-device',
      inputs: [mixerInputSlotId],
      outputs: [mixerOutputSlotId],
    })

    slots.push({
      id: noteInputSlotId,
      ownerNodeId: instrumentNodeId,
      direction: 'input',
      signalType: 'note-stream',
      channelLayout: null,
    })
    slots.push({
      id: audioOutputSlotId,
      ownerNodeId: instrumentNodeId,
      direction: 'output',
      signalType: 'audio-stream',
      channelLayout: 'stereo',
    })
    slots.push({
      id: mixerInputSlotId,
      ownerNodeId: mixerNodeId,
      direction: 'input',
      signalType: 'audio-stream',
      channelLayout: 'stereo',
    })
    slots.push({
      id: mixerOutputSlotId,
      ownerNodeId: mixerNodeId,
      direction: 'output',
      signalType: 'audio-stream',
      channelLayout: 'stereo',
    })

    edges.push({
      fromSlotId: audioOutputSlotId,
      toSlotId: mixerInputSlotId,
      signalType: 'audio-stream',
      gainDb: 0,
      isEnabled: true,
    })
    edges.push({
      fromSlotId: mixerOutputSlotId,
      toSlotId: resolveBusInputSlotId(instrument.mixer?.outputBusId ?? null, busIds),
      signalType: 'audio-stream',
      gainDb: 0,
      isEnabled: true,
    })

    instrumentLanes.push({
      id: instrument.id,
      order,
      instrumentNodeId,
      noteInputSlotId,
      audioOutputSlotId,
    })
  })

  project.mixGraph.buses.forEach((bus) => {
    const nodeId = mixBusNodeId(bus.id)
    const inputSlotId = mixBusInputSlotId(bus.id)
    const outputSlotId = mixBusOutputSlotId(bus.id)
    const targetBusId = bus.mixer.outputBusId
    const safeTargetBusId = targetBusId && targetBusId !== bus.id && busIds.has(targetBusId)
      ? targetBusId
      : null

    nodes.push({
      id: nodeId,
      name: bus.name,
      kind: 'mixer-device',
      inputs: [inputSlotId],
      outputs: [outputSlotId],
    })

    slots.push({
      id: inputSlotId,
      ownerNodeId: nodeId,
      direction: 'input',
      signalType: 'audio-stream',
      channelLayout: 'stereo',
    })
    slots.push({
      id: outputSlotId,
      ownerNodeId: nodeId,
      direction: 'output',
      signalType: 'audio-stream',
      channelLayout: 'stereo',
    })

    edges.push({
      fromSlotId: outputSlotId,
      toSlotId: resolveBusInputSlotId(safeTargetBusId, busIds),
      signalType: 'audio-stream',
      gainDb: 0,
      isEnabled: true,
    })
  })

  return {
    nodes,
    slots,
    edges,
    instrumentLanes,
  }
}

export function mixBusNodeId(busId: string) {
  return `bus:${busId}:mixer-device`
}

export function mixBusInputSlotId(busId: string) {
  return `bus:${busId}:audio-in`
}

export function mixBusOutputSlotId(busId: string) {
  return `bus:${busId}:audio-out`
}

function resolveBusInputSlotId(targetBusId: string | null, busIds: Set<string>) {
  if (targetBusId && busIds.has(targetBusId)) {
    return mixBusInputSlotId(targetBusId)
  }

  return 'system:master-mixer:audio-in'
}
