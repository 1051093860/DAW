import { useEffect, useRef } from 'react'
import { deserializeProject, serializeProject } from '@daw/project-model'
import { dispatchProjectCommand, type ProjectCommand, useProjectStore, useTransportStore } from '@daw/store'

export type WindowMode = 'main' | 'piano-roll' | 'fragment-entry' | 'instrument'

type WindowSyncMessage =
  | { type: 'request-state'; senderId: string }
  | { type: 'project-state'; senderId: string; targetId?: string; project: string }
  | { type: 'project-command'; senderId: string; command: ProjectCommand }
  | {
      type: 'transport-state'
      senderId: string
      targetId?: string
      transport: {
        isPlaying: boolean
        playheadBeat: number
        bpm: number
        mode: 'stopped' | 'arrangement' | 'audition' | 'scrub'
      }
    }

const CHANNEL_NAME = 'daw-window-sync'

export function useWindowSync(mode: WindowMode) {
  const windowIdRef = useRef<string>(crypto.randomUUID())
  const applyingRemoteProjectRef = useRef(false)
  const applyingRemoteTransportRef = useRef(false)
  const channelRef = useRef<BroadcastChannel | null>(null)

  useEffect(() => {
    const channel = new BroadcastChannel(CHANNEL_NAME)
    channelRef.current = channel
    const windowId = windowIdRef.current

    const sendProjectState = (targetId?: string) => {
      channel.postMessage({
        type: 'project-state',
        senderId: windowId,
        targetId,
        project: serializeProject(useProjectStore.getState().project),
      } satisfies WindowSyncMessage)
    }

    const sendTransportState = (targetId?: string) => {
      const { isPlaying, playheadBeat, bpm, mode } = useTransportStore.getState()
      channel.postMessage({
        type: 'transport-state',
        senderId: windowId,
        targetId,
        transport: { isPlaying, playheadBeat, bpm, mode },
      } satisfies WindowSyncMessage)
    }

    const unsubscribeProject = useProjectStore.subscribe((state, previousState) => {
      if (applyingRemoteProjectRef.current) {
        applyingRemoteProjectRef.current = false
        return
      }

      const projectChanged = !previousState || state.project !== previousState.project
      const historyChanged =
        !previousState ||
        state.historyIndex !== previousState.historyIndex ||
        state.history.length !== previousState.history.length

      // Ignore transient drag updates that mutate project state without committing undo history.
      if (!projectChanged || !historyChanged) {
        return
      }

      sendProjectState()
    })

    const unsubscribeTransport = useTransportStore.subscribe((state, previousState) => {
      if (applyingRemoteTransportRef.current) {
        applyingRemoteTransportRef.current = false
        return
      }

      if (mode === 'main') {
        const previousPlayheadBeat = previousState?.playheadBeat ?? state.playheadBeat
        const playheadDelta = Math.abs(state.playheadBeat - previousPlayheadBeat)
        const coarsePlayheadStep = 0.125
        const changedTransportMode =
          !previousState ||
          state.isPlaying !== previousState.isPlaying ||
          state.bpm !== previousState.bpm ||
          state.mode !== previousState.mode

        if (!changedTransportMode && playheadDelta < coarsePlayheadStep) {
          return
        }

        sendTransportState()
      }
    })

    channel.onmessage = (event: MessageEvent<WindowSyncMessage>) => {
      const message = event.data
      if (message.senderId === windowId) {
        return
      }

      if ('targetId' in message && message.targetId && message.targetId !== windowId) {
        return
      }

      switch (message.type) {
        case 'request-state':
          if (mode === 'main') {
            sendProjectState(message.senderId)
            sendTransportState(message.senderId)
          }
          break

        case 'project-state':
          applyingRemoteProjectRef.current = true
          useProjectStore.getState().loadProject(deserializeProject(message.project))
          break

        case 'project-command':
          if (mode === 'main') {
            dispatchProjectCommand(message.command)
          }
          break

        case 'transport-state':
          if (mode === 'main') {
            break
          }

          applyingRemoteTransportRef.current = true
          useTransportStore.setState(message.transport)
          break
      }
    }

    if (mode !== 'main') {
      channel.postMessage({ type: 'request-state', senderId: windowId } satisfies WindowSyncMessage)
    }

    return () => {
      unsubscribeProject()
      unsubscribeTransport()
      channelRef.current = null
      channel.close()
    }
  }, [mode])

  const sendProjectCommand = (command: ProjectCommand) => {
    if (mode === 'main') {
      dispatchProjectCommand(command)
      return
    }

    channelRef.current?.postMessage({
      type: 'project-command',
      senderId: windowIdRef.current,
      command,
    } satisfies WindowSyncMessage)
  }

  return { sendProjectCommand }
}
