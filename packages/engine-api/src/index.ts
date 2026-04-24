import type { Project } from '@daw/project-model'

export interface RuntimeBatchNoteEventDefinition {
  samplePos: number
  laneId: string
  pitch: number
  vel: number
  noteOn: boolean
}

export interface RuntimeCurveValueWriteDefinition {
  targetId: string
  parameter: string
  value: number
  samplePos?: number | null
  rampDurationSamples?: number | null
}

export interface RuntimeSlotAudioWriteDefinition {
  slotId: string
  samples: number[]
  samplePos?: number | null
}

export interface RuntimeSchedulerBatchDefinition {
  noteEvents: RuntimeBatchNoteEventDefinition[]
  curveValueWrites: RuntimeCurveValueWriteDefinition[]
  slotAudioWrites: RuntimeSlotAudioWriteDefinition[]
}

export function instrumentLaneNodeId(instrumentId: string) {
  return `lane:${instrumentId}:instrument-device`
}

export function instrumentMixerNodeId(instrumentId: string) {
  return `lane:${instrumentId}:mixer-device`
}

export interface IAudioEngine {
  play(): void
  stop(): void
  getPlayheadSample(): number | Promise<number>
  setParameter(slot: number, value: number): void
  configureSampler(instrumentId: string, soundFontPath: string | null, bank: number, preset: number, gainDb: number): Promise<{ ok: boolean; error: string | null }>
  configureVst3(instrumentId: string, pluginPath: string | null, pluginStorage: string | null): Promise<{ instrumentId: string; pluginPath: string | null; pluginFormat: string | null; pluginStorage: string | null; configured: boolean; valid: boolean; error: string | null }>
  applySchedulerBatch(batch: RuntimeSchedulerBatchDefinition): Promise<{ ok: boolean; error: string | null }>
  scheduleNote(samplePos: number, instrumentId: string, pitch: number, vel: number, noteOn: boolean): void
}

export interface TransportSnapshot {
  isPlaying: boolean
  mode: 'stopped' | 'arrangement' | 'audition' | 'scrub'
}

export class PatternScheduler {
  private intervalId?: ReturnType<typeof setInterval>
  private sampleRate = 48000
  private readonly LOOKAHEAD_SAMPLES = 48000 * 0.05 // 50ms lookahead

  start(
    engine: IAudioEngine,
    getProject: () => Project,
    getBpm: () => number,
    getTransport: () => TransportSnapshot
  ) {
    this.intervalId = setInterval(async () => {
      const transport = getTransport()
      if (transport.mode !== 'arrangement' || !transport.isPlaying) {
        return
      }

      const currentSample = await Promise.resolve(engine.getPlayheadSample())
      const endSample = currentSample + this.LOOKAHEAD_SAMPLES
      const bpm = getBpm()
      const project = getProject()
      const hasSoloTracks = project.tracks.some((track) => track.isSolo)

      const batch: RuntimeSchedulerBatchDefinition = {
        noteEvents: [],
        curveValueWrites: [],
        slotAudioWrites: [],
      }

      for (const track of project.tracks) {
        if (!isTrackAudible(track.isMuted, track.isSolo, hasSoloTracks)) continue
        for (const placement of track.placements) {
          if (placement.isMuted) continue
          const fragment = project.fragments.find((candidate) => candidate.id === placement.fragmentId)
          if (!fragment) continue

          for (const entry of fragment.entries) {
            if (entry.type !== 'piano-roll') {
              continue
            }

            const pattern = project.patterns.find((candidate) => candidate.id === entry.patternId)
            if (!pattern) continue

            for (const note of pattern.notes) {
              const absStartBeat = placement.startBeat + note.startBeat
              const startSample = beatToSample(absStartBeat, bpm, this.sampleRate)
              const endNoteSample = beatToSample(
                absStartBeat + note.durationBeats,
                bpm,
                this.sampleRate
              )

              if (startSample >= currentSample && startSample < endSample) {
                if (!entry.instrumentId) {
                  continue
                }

                batch.noteEvents.push({
                  samplePos: startSample,
                  laneId: entry.instrumentId,
                  pitch: note.pitch,
                  vel: note.velocity,
                  noteOn: true,
                })
                batch.noteEvents.push({
                  samplePos: endNoteSample,
                  laneId: entry.instrumentId,
                  pitch: note.pitch,
                  vel: 0,
                  noteOn: false,
                })
              }
            }
          }

          for (const entry of fragment.entries) {
            if (entry.type !== 'envelope' || !entry.targetInstrumentId) {
              continue
            }

            const writes = buildEnvelopeCurveWrites({
              currentSample,
              endSample,
              bpm,
              sampleRate: this.sampleRate,
              placementStartBeat: placement.startBeat,
              placementDurationBeats: placement.durationBeats,
              targetInstrumentId: entry.targetInstrumentId,
              target: entry.target ?? { type: 'mixer-volume-db' },
              points: entry.points,
            })
            batch.curveValueWrites.push(...writes)
          }
        }
      }

      if (batch.noteEvents.length > 0 || batch.curveValueWrites.length > 0 || batch.slotAudioWrites.length > 0) {
        await engine.applySchedulerBatch(batch)
      }
    }, 16)
  }

  stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId)
    }
  }
}

function beatToSample(beat: number, bpm: number, sampleRate: number): number {
  return Math.floor((beat * (60 / bpm)) * sampleRate)
}

function isTrackAudible(isMuted: boolean, isSolo: boolean, hasSoloTracks: boolean) {
  if (isMuted) {
    return false
  }

  if (hasSoloTracks) {
    return isSolo
  }

  return true
}

function buildEnvelopeCurveWrites(args: {
  currentSample: number
  endSample: number
  bpm: number
  sampleRate: number
  placementStartBeat: number
  placementDurationBeats: number
  targetInstrumentId: string
  target: { type: 'mixer-volume-db' } | { type: 'mixer-pan' } | { type: 'vst3-param'; parameterId: string }
  points: Array<{ x: number; y: number }>
}): RuntimeCurveValueWriteDefinition[] {
  const {
    currentSample,
    endSample,
    bpm,
    sampleRate,
    placementStartBeat,
    placementDurationBeats,
    targetInstrumentId,
    target,
    points,
  } = args

  if (points.length === 0) {
    return []
  }

  const sortedPoints = [...points]
    .map((point) => ({ x: clamp01(point.x), y: clamp01(point.y) }))
    .sort((left, right) => left.x - right.x)

  if (sortedPoints.length === 1) {
    const point = sortedPoints[0]!
    const samplePos = beatToSample(placementStartBeat + placementDurationBeats * point.x, bpm, sampleRate)
    if (samplePos < currentSample || samplePos >= endSample) {
      return []
    }

    return [{
      ...resolveEnvelopeWriteTarget(targetInstrumentId, target, point.y),
      samplePos,
      rampDurationSamples: 0,
    }]
  }

  const writes: RuntimeCurveValueWriteDefinition[] = []
  for (let index = 0; index < sortedPoints.length - 1; index += 1) {
    const startPoint = sortedPoints[index]!
    const endPoint = sortedPoints[index + 1]!
    const startSample = beatToSample(
      placementStartBeat + placementDurationBeats * startPoint.x,
      bpm,
      sampleRate,
    )
    const endSegmentSample = beatToSample(
      placementStartBeat + placementDurationBeats * endPoint.x,
      bpm,
      sampleRate,
    )

    if (endSegmentSample <= currentSample || startSample >= endSample) {
      continue
    }

    const clippedStart = Math.max(startSample, currentSample)
    const clippedEnd = Math.min(endSegmentSample, endSample)
    if (clippedEnd <= clippedStart) {
      continue
    }

    const totalDuration = Math.max(1, endSegmentSample - startSample)
    const clippedStartProgress = (clippedStart - startSample) / totalDuration
    const clippedEndProgress = (clippedEnd - startSample) / totalDuration
    const clippedStartValue = lerp(startPoint.y, endPoint.y, clippedStartProgress)
    const clippedEndValue = lerp(startPoint.y, endPoint.y, clippedEndProgress)

    writes.push({
      ...resolveEnvelopeWriteTarget(targetInstrumentId, target, clippedEndValue),
      samplePos: clippedStart,
      rampDurationSamples: Math.max(0, clippedEnd - clippedStart),
    })

    if (clippedStart === currentSample && index === 0) {
      writes.unshift({
        ...resolveEnvelopeWriteTarget(targetInstrumentId, target, clippedStartValue),
        samplePos: clippedStart,
        rampDurationSamples: 0,
      })
    }
  }

  return writes
}

function normalizedEnvelopeValueToDb(value: number): number {
  return -60 + clamp01(value) * 66
}

function resolveEnvelopeWriteTarget(
  targetInstrumentId: string,
  target: { type: 'mixer-volume-db' } | { type: 'mixer-pan' } | { type: 'vst3-param'; parameterId: string },
  normalizedValue: number,
): Pick<RuntimeCurveValueWriteDefinition, 'targetId' | 'parameter' | 'value'> {
  if (target.type === 'mixer-pan') {
    return {
      targetId: instrumentMixerNodeId(targetInstrumentId),
      parameter: 'mixer-pan',
      value: clamp01(normalizedValue) * 2 - 1,
    }
  }

  if (target.type === 'vst3-param') {
    return {
      targetId: instrumentLaneNodeId(targetInstrumentId),
      parameter: `vst3-param:${target.parameterId}`,
      value: clamp01(normalizedValue),
    }
  }

  return {
    targetId: instrumentMixerNodeId(targetInstrumentId),
    parameter: 'mixer-volume-db',
    value: normalizedEnvelopeValueToDb(normalizedValue),
  }
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value))
}

function lerp(start: number, end: number, progress: number): number {
  const clampedProgress = clamp01(progress)
  return start + (end - start) * clampedProgress
}

export function startPlayheadSync(
  engine: IAudioEngine,
  isPlaying: () => boolean,
  setPlayhead: (beat: number) => void,
  getBpm: () => number,
  sampleRate = 48000
) {
  let cancelled = false

  async function frame() {
    if (cancelled) {
      return
    }

    if (isPlaying()) {
      const sample = await Promise.resolve(engine.getPlayheadSample())
      if (cancelled) {
        return
      }
      const bpm = getBpm()
      const beat = sample / ((60 / bpm) * sampleRate)
      setPlayhead(beat)
    }
    requestAnimationFrame(frame)
  }

  requestAnimationFrame(frame)

  return () => {
    cancelled = true
  }
}
