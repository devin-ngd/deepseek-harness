/** App-owned ArkWeb document retains the existing renderer; only scoped rich requests cross its private native message port. */
import { BrowserRichRenderer, MOBILE_RENDERER_VERSION } from './rich-renderer.ts'
import { object, decodeRich, decodeRichAppearance, string, type MobileRichMount } from './domain.ts'
import type { JsonValue } from './upstream.ts'
import { jsonPayload } from './wire.ts'
import { id } from './protocol.ts'
import { parseProductPolicy } from './native-product-facade.ts'
let active = false
window.addEventListener('message', function bootstrap(event: MessageEvent) {
  if (active || event.ports.length !== 1 || typeof event.data !== 'string') return; let policy: ReturnType<typeof parseProductPolicy>; try { const packet = object(JSON.parse(event.data)); if (packet.protocol !== 'harmony-product-rich/1') return; policy = parseProductPolicy(JSON.stringify(packet.policy)) } catch (error) { void error; return }; active = true; window.removeEventListener('message', bootstrap)
  const port = event.ports[0]!, frame = document.querySelector<HTMLIFrameElement>('#rich-frame'); if (frame === null) { port.close(); return }
  const pending = new Map<string, { resolve(value: JsonValue): void; reject(error: Error): void; timer: number }>(); let next = 0, closed = false, mounted: MobileRichMount | undefined, tail = Promise.resolve(), queuedBytes = 0, queuedFrames = 0
  const renderer = new BrowserRichRenderer(frame, { request: async (operation, payload) => { if (closed || pending.size >= policy.transport.maxPending || !['rich.snapshot', 'rich.saveDraft', 'rich.invoke', 'rich.status', 'rich.dispose'].includes(operation)) throw new Error('rich port denied'); if (operation === 'rich.dispose') return { disposed: true }; const request = 'renderer-' + ++next; return new Promise<JsonValue>((resolve, reject) => { const timer = window.setTimeout(() => { pending.delete(request); reject(new Error('rich request timeout')) }, policy.transport.timeoutMs); pending.set(request, { resolve, reject, timer }); port.postMessage(JSON.stringify({ kind: 'rich.request', id: request, operation, payload })) }) } }, {
    rendererVersion: MOBILE_RENDERER_VERSION, packetBytes: policy.domain.maxBytes, maxPackets: policy.duplicateCap, scrollInDocument: true,
    onHeight: (mount, height) => {
      if (!closed) port.postMessage(JSON.stringify({ kind: 'rich.resize', mountId: mount.mountId, renderRevision: mount.snapshot.scope.renderRevision, height }))
    },
  })
  const close = () => { if (closed) return; closed = true; for (const wait of pending.values()) { clearTimeout(wait.timer); wait.reject(new Error('rich document closed')) }; pending.clear(); frame.srcdoc = ''; void renderer.close().catch(error => { void error }); port.close() }
  port.onmessage = message => { if (closed || typeof message.data !== 'string') return; const raw = message.data, bytes = new TextEncoder().encode(raw).length; if (bytes > policy.domain.maxBytes || queuedBytes + bytes > policy.transport.maxPacketBytes || queuedFrames >= policy.transport.maxQueuedFrames) { port.postMessage('{"kind":"rich.failed"}'); close(); return }; queuedBytes += bytes; queuedFrames++; tail = tail.then(async () => { if (closed) return; const value = object(JSON.parse(raw)); if (value.kind === 'rich.reply') { const request = string(value.id, 128), wait = pending.get(request); if (wait !== undefined) { pending.delete(request); clearTimeout(wait.timer); value.error === true ? wait.reject(new Error('rich request refused')) : wait.resolve(jsonPayload(value.value)) }; return }; if (value.kind === 'rich.clear') { if (mounted === undefined) return; mounted = undefined; await renderer.close(); frame.srcdoc = ''; return }; if (value.kind !== 'rich.mount') throw new Error('rich document denied'); const candidate = object(value.mount), snapshot = object(candidate.snapshot), scope = object(snapshot.scope), reference = { sessionId: id<'SessionId'>(string(scope.sessionId, 256)), messageId: string(scope.messageId, 256), blockId: string(scope.blockId, 256), fallback: '' };
    const appearance = decodeRichAppearance(candidate.appearance)
    const mount: MobileRichMount = {
      mountId: id<'rich-inline-mount'>(string(candidate.mountId, 256)),
      snapshot: decodeRich(snapshot, reference, policy.domain),
      ...(appearance === undefined ? {} : { appearance }),
    }
    if (mounted?.mountId === mount.mountId && renderer.update(mount.snapshot)) { mounted = mount; return }; mounted = mount; await renderer.open(mount) }).catch(error => { void error; if (!closed) { port.postMessage('{"kind":"rich.failed"}'); close() } }).finally(() => { queuedBytes -= bytes; queuedFrames-- }) }
  port.start(); port.postMessage('{"kind":"rich.ready"}')
  window.addEventListener('pagehide', close, { once: true })
})
