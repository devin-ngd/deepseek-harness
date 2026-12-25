/** Paired desktop listeners share one authenticated device channel per mount. */
import { setTimeout as delay } from 'node:timers/promises'
import { openDeviceEndpoint, type DeviceEndpoint, type DeviceLinkPorts } from '../../src/device-lan.ts'
import { PairedRelayFailure } from '../../src/paired-relay.ts'

export interface DeviceListeners {
  readonly listeners: readonly (() => DeviceLinkPorts | Promise<DeviceLinkPorts>)[]
  readonly reconnectMs: number
  /** Only enable for phones sending periodic authenticated requests on both carriers. */
  readonly peerIdleMs?: number | undefined
  /** Activated only after the first encrypted heartbeat from a paired relay phone. */
  readonly relayHeartbeatTimeoutMs?: number | undefined
}

type EndpointArgs = Parameters<typeof openDeviceEndpoint>
export function openDesktopDeviceEndpoint(trust: EndpointArgs[0], policy: EndpointArgs[1], ports: DeviceLinkPorts | DeviceListeners,
  received: EndpointArgs[3], ready: EndpointArgs[4], notice: EndpointArgs[5], lifetime: AbortSignal, diagnostic?: EndpointArgs[7]): DeviceEndpoint {
  if (!('listeners' in ports)) return openDeviceEndpoint(trust, policy, ports, received, ready, notice, lifetime, diagnostic)
  const controllers = ports.listeners.map(() => new AbortController())
  let selected: AbortController | undefined, active: DeviceEndpoint | undefined
  let closed = false
  let peerTimer: NodeJS.Timeout | undefined
  let heartbeatActive = false
  const finish = (state: 'failed' | 'closed') => {
    if (closed) return
    closed = true
    clearTimeout(peerTimer)
    lifetime.removeEventListener('abort', close)
    for (const controller of controllers) controller.abort()
    notice(state)
  }
  const close = () => finish('closed')
  lifetime.addEventListener('abort', close, { once: true })
  if (lifetime.aborted) close()
  const tasks = ports.listeners.map(async (acquire, index) => {
    const controller = controllers[index]!, signal = controller.signal
    while (!signal.aborted) {
      let carrier: DeviceLinkPorts | undefined, endpoint: DeviceEndpoint | undefined
      const ended = Promise.withResolvers<'closed' | 'failed'>()
      const stop = () => ended.resolve('closed')
      signal.addEventListener('abort', stop, { once: true })
      try {
        carrier = await acquire()
        if (signal.aborted) return
        const relay = !('lan' in carrier)
        endpoint = openDeviceEndpoint(trust, policy, carrier, async packet => {
          if (signal.aborted || selected !== controller) return
          if (relay && packet !== null && typeof packet === 'object' && !Array.isArray(packet)
            && 'kind' in packet && packet.kind === 'device-relay-heartbeat' && Object.keys(packet).length === 1) {
            if (!heartbeatActive && ports.relayHeartbeatTimeoutMs !== undefined) {
              clearTimeout(peerTimer)
              peerTimer = setTimeout(close, ports.relayHeartbeatTimeoutMs)
              heartbeatActive = true
            } else peerTimer?.refresh()
            return
          }
          peerTimer?.refresh()
          await received(packet)
        }, (binding, connection, expiresAt) => {
          if (signal.aborted || binding.signal.aborted || selected !== undefined) return
          selected = controller
          active = endpoint
          if (ports.peerIdleMs !== undefined) peerTimer = setTimeout(close, ports.peerIdleMs)
          for (const other of controllers) if (other !== controller) other.abort()
          binding.signal.addEventListener('abort', close, { once: true })
          ready(binding, connection, expiresAt)
        }, ended.resolve, signal, diagnostic)
        const state = await ended.promise
        if (selected === controller) finish(state)
      } catch (error) {
        if (selected === controller) { finish('failed'); throw error }
      } finally {
        signal.removeEventListener('abort', stop)
        if (endpoint !== undefined) {
          endpoint.close()
          try { await endpoint.settled() }
          catch (error) {
            if (!(error instanceof PairedRelayFailure) || error.cleanupFailed) throw error
          }
        } else if (carrier !== undefined) {
          if ('lan' in carrier) await carrier.lan.close()
          else carrier.control.terminate()
        }
      }
      if (!signal.aborted) await delay(ports.reconnectMs, undefined, { signal }).catch(error => { if (!signal.aborted) throw error })
    }
  })
  const settled = Promise.allSettled(tasks.map(task => task.catch(error => { finish('failed'); throw error })))
  return { close, async send(value) {
    if (closed || active === undefined) throw new Error('device connection unavailable')
    await active.send(value)
  }, async settled() {
    if ((await settled).some(result => result.status === 'rejected')) throw new Error('device listener cleanup failed')
  } }
}
