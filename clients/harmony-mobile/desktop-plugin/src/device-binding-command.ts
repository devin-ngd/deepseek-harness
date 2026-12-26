/** Normal local desktop commands for explicit device-wide binding; disabled loading creates no identity, record or transport. */
import type { Context } from '@deepseek-ai/cordis'
import type { CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'
import type {} from '@deepseek-ai/dsh-user-questions'
import { z } from 'zod'
import { randomUUID, randomBytes } from 'node:crypto'
import { DeviceBindingOwner, type DeviceBindingPolicy } from './device-binding.ts'
import { CredentialDeviceBindingStorage } from './device-binding-storage.ts'
import { DeviceBindingProfileProvider, deviceProfileSessionPorts } from './device-binding-profile.ts'
import { DeviceBindingDesktopRelay, type DeviceInteractionPoll } from './device-binding-relay.ts'
import { DevicePushRegistration } from './device-push-registration.ts'
import { DevicePushSender } from './device-push-sender.ts'
import { DeviceNotifier } from './device-notifier.ts'
import { DeviceInteractionAccess } from './device-interaction.ts'
import { DeviceInteractionConsent } from './device-interaction-consent.ts'
import { sendSystemPush, validSystemPushTarget } from '../../src/system-push-send.ts'
import { DesktopIdentitySigner } from './identity.ts'
import { WindowsCurrentUserProtection } from './windows-protection.ts'
import { openDesktopWssPorts, startDesktopEndpointPublisher, validateDesktopWssPolicy } from '../../integration/desktop-wss.ts'
import { openDesktopLanPorts } from '../../integration/desktop-lan.ts'
import { subscribeDesktopReverse } from '../../integration/desktop-reverse.ts'
import { isDeviceLanEndpoint, isDeviceTailnetAddress } from '../../src/device-lan-address.ts'
import { validatePairedRelayPolicy } from '../../src/paired-relay.ts'
import { deviceBindingSchema, deviceRelayPairId, type DeviceBinding } from '../../src/device-binding-protocol.ts'
import { id } from '../../src/protocol.ts'
import * as Desktop from './index.ts'
import { CredentialDeviceRouteStorage } from './device-route-storage.ts'
import { DeviceRouteOwner } from '../../src/device-route-owner.ts'
import { DeviceCommandPreparationError, deviceCommandFailure } from './device-command-error.ts'
import type { DeviceRoute } from '../../src/device-route-protocol.ts'
import { deviceCommandStep } from './device-command-step.ts'
import { nodeE2EPrimitives } from '../../integration/p256-channel.ts'
import { AutomaticConnection } from '../../src/automatic-connection.ts'
import { DeviceWorkspaceAccess } from './workspace-access.ts'
import { WorkspaceConsent } from './workspace-consent.ts'
import { WorkspaceError } from './workspace-channel.ts'
import { deviceSnapshotMaxBytes } from './session-window.ts'

const positive = z.number().int().positive().max(0x7fffffff), identifier = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/), alias = z.string().regex(/^[a-z][a-z0-9-]{0,126}$/)
const workspaceReapproval = 'The encrypted phone connection changed. Approve workspace access again after reconnecting.'
const tailnetAddress = z.string().refine(isDeviceTailnetAddress)
const settings = z.object({ enabled: z.literal(true), desktopId: identifier, deviceId: identifier, identityAlias: alias, phoneIdentityAlias: alias, audience: z.string().max(253).regex(/^[a-z0-9.-]+$/), identityProtectionTimeoutMs: positive,
  connectionMode: z.enum(['paired', 'window']).default('paired'), reconnectMs: positive.default(5000),
  commandName: z.enum(['harmony-device', 'feijian-device']).default('harmony-device'),
  notify: z.object({ settleMs: positive.max(60000).default(8000), reopenMs: positive.max(60000).default(1000) }).strict().default(() => ({ settleMs: 8000, reopenMs: 1000 })),
  historyPage: z.object({ maxMessages: positive.max(50), targetBytes: positive, openingMaxMessages: positive.max(50).optional(),
    turnWindow: z.object({ minMessages: positive, minTurns: positive }).strict().optional() }).strict()
    .refine(value => value.turnWindow === undefined || value.turnWindow.minMessages <= value.maxMessages).optional(),
  lan: z.object({ address: z.string().optional(), port: positive.max(65535), peerIdleMs: positive.optional(), pingIntervalMs: positive.optional(), reversePingIntervalMs: positive.optional(), relayHeartbeatTimeoutMs: positive.optional(),
    tailnet: z.object({ localAddress: tailnetAddress, peerAddress: tailnetAddress }).strict().refine(value => value.localAddress !== value.peerAddress).optional(),
    rendezvous: z.object({ wlanInterface: z.string().min(1).max(128).optional(), tailnetInterface: z.string().min(1).max(128).optional(), tailnetPeerAddress: tailnetAddress.optional() }).strict()
      .refine(value => (value.tailnetInterface === undefined) === (value.tailnetPeerAddress === undefined)
        && (value.tailnetInterface === undefined || value.wlanInterface !== value.tailnetInterface)).optional(),
  }).strict().refine(value => (value.address === undefined || value.tailnet === undefined && isDeviceLanEndpoint(value.address, value.port))
    && (value.rendezvous === undefined || value.address === undefined && value.tailnet === undefined)).optional(),
  enrollmentTtlMs: positive.max(600000), connectionTtlMs: positive.max(1800000), challengeTtlMs: positive, maxChallenges: positive, maxCatalogRows: positive, maxPublicBytes: positive, routingTtlMs: positive, journalMode: z.enum(['create', 'reopen']),
  relay: z.object({ maxProofs: positive, maxQueuedBytes: positive, maxChallengeTtlMs: positive, maxRoomTtlMs: positive, handshakeMs: positive, e2e: z.object({ maxFrameBytes: positive, maxPlaintextBytes: positive, maxFrames: positive }).strict() }).strict(),
  wss: z.object({ host: z.string(), handshakeMs: positive, maxFrameBytes: positive, maxBufferedBytes: positive, maxControlFrames: positive }).strict(),
  workspace: z.object({ ttlMs: positive.max(1800000), traceRequests: z.boolean().optional(),
    channel: z.object({ maxRequestBytes: positive, maxResponseBytes: positive }).strict(),
    wire: z.object({ maxChunkBytes: positive.max(1048576), maxBufferedBytes: positive, maxBodyBytes: positive, maxBodies: positive, maxStreams: positive, maxRequestBytes: positive }).strict(),
    shell: z.object({ distIndex: z.string().min(1), limits: z.object({ maxFiles: positive, maxFileBytes: positive, maxTotalBytes: positive }).strict() }).strict().optional(),
  }).strict().refine(value => value.wire.maxChunkBytes <= value.wire.maxBufferedBytes && value.wire.maxBodyBytes <= value.wire.maxBufferedBytes && value.channel.maxResponseBytes <= value.wire.maxBodyBytes).optional(),
}).strict()
/** Explicit device-mode deployment settings; profile is fixed to desktop and legacy pairing is a separate entry. */
export type DeviceCommandOptions = z.infer<typeof settings>
/** Default-disabled normal product entry. */
export const name = '@deepseek-ai/dsh-experimental-harmony-mobile/device'
const required = ['commands', 'userQuestions', 'connection', 'agents', 'sessionController', 'modelController', 'sessionPersistence', 'credentials', 'authorization', 'remoteAccess', 'profileContext', 'typert', 'typertGateway', 'richInline', 'workspaceRegistry', 'storageDomain'] as const
/** Wait for original services and isolated credentials before registering any command. */
export const inject = [...required]
function commandServices(options: DeviceCommandOptions): Array<(typeof required)[number] | 'clientModules'> {
  return options.workspace === undefined ? [...required] : [...required, 'clientModules']
}
interface Prepared { readonly context: Context; readonly owner: DeviceBindingOwner; readonly routes: DeviceRouteOwner; readonly signer: DesktopIdentitySigner; readonly storage: CredentialDeviceBindingStorage; readonly workspace?: DeviceWorkspaceAccess; readonly push: DevicePushRegistration; readonly sender: DevicePushSender; dispose(): Promise<void> }
class DeviceCommand {
  private readonly authority = {}
  private readonly lifetime = new AbortController()
  private prepared: Prepared | undefined
  private product: (() => Promise<void>) | undefined
  private busy = false
  private stopping = false
  private workspaceApproval: { readonly controller: AbortController; readonly settled: Promise<void> } | undefined
  private offered = false
  private closed = false
  private relay: DeviceBindingDesktopRelay | undefined
  private notifier: { readonly registration: string; readonly service: DeviceNotifier } | undefined
  private readonly workspaceConsent: WorkspaceConsent | undefined
  private readonly interactionConsent: DeviceInteractionConsent
  private lastInteractionPoll: DeviceInteractionPoll = { at: null, sessionId: null, enabled: null, itemCount: null, reason: null }
  private readonly automatic: AutomaticConnection | undefined
  constructor(private readonly ctx: Context, private readonly options: DeviceCommandOptions) {
    this.interactionConsent = new DeviceInteractionConsent(ctx, options.desktopId, options.deviceId)
    if (options.workspace !== undefined) this.workspaceConsent = new WorkspaceConsent(ctx, options.desktopId, options.deviceId)
    if (options.connectionMode === 'paired') this.automatic = new AutomaticConnection({ available: () => !this.closed && !this.busy && !this.stopping && !this.offered, connected: () => this.product !== undefined && this.relay?.terminalState === undefined, connect: async () => { this.busy = true; try { await this.connectSaved() } finally { this.busy = false } }, disconnect: () => this.clear(), failed: () => this.ctx.logger('harmony-device').warn('Saved phone connection unavailable; retrying') }, { after: (ms, callback) => { const timer = setTimeout(callback, ms); return () => clearTimeout(timer) } }, options.reconnectMs)
  }
  startAutomatic(): void { void this.automatic?.start().catch(error => { void error; this.ctx.logger('harmony-device').warn('Saved phone connection unavailable; retrying') }) }
  private async connectSaved(): Promise<boolean> {
    const raw = await new CredentialDeviceBindingStorage(this.ctx, this.options.desktopId, this.options.deviceId).read()
    if (raw === null || deviceBindingSchema.parse(JSON.parse(raw)).revoked) {
      if (this.notifier !== undefined) await this.clear()
      return false
    }
    if (this.product !== undefined) await this.clear(true)
    try {
      const prepared = await this.prepare(), record = await prepared.owner.publicRecord(this.authority)
      if (record === null || record.revoked) return false
      await this.openProduct(prepared, record)
      return true
    } catch (error) { await this.clear(true); throw error }
  }
  private async openProduct(prepared: Prepared, record: DeviceBinding, route?: DeviceRoute): Promise<void> {
    const lan = this.options.lan
    if (lan !== undefined && route !== undefined) throw new Error('LAN requires the saved device binding')
    const provider = await deviceCommandStep('profile-provider', () => new DeviceBindingProfileProvider(prepared.context, Date.now))
    const registration = JSON.stringify(record)
    if (this.notifier?.registration !== registration) {
      await this.closeNotifier()
      const service = await deviceCommandStep('notifier-create', () => {
        const ctx = this.ctx
        const storage = new CredentialDeviceBindingStorage(ctx, record.desktopId, record.deviceId)
        const push = new DevicePushRegistration(ctx, record.desktopId, record.deviceId)
        const sender = new DevicePushSender(ctx, record.desktopId, record.deviceId)
        const binding = async () => await storage.read() === registration ? record : null
        return new DeviceNotifier(ctx, {
          follow: (sessionId, signal) => ctx.sessionController.follow({ address: { kind: 'session', sessionId }, assistantStream: true }, signal),
          visible: async sessionId => await binding() !== null && (await ctx.sessionController.list({}, AbortSignal.timeout(30000))).items.some(row => row.sessionId === sessionId && row.origin !== 'subagent'),
          binding,
          token: selected => push.resolve(selected),
          sender: () => sender.resolve(),
          settleMs: this.options.notify.settleMs,
          reopenMs: this.options.notify.reopenMs,
        })
      })
      this.notifier = { registration, service }
    }
    const notifier = this.notifier.service
    const { options, spec } = await deviceCommandStep('transport-policy', () => {
      const options: Desktop.Options = {
        enabled: true, desktopId: record.desktopId, profileId: 'desktop', relayEnabled: true,
        journalMode: this.options.journalMode === 'create' ? 'create-or-reopen' : 'reopen',
        snapshotMaxBytes: deviceSnapshotMaxBytes(this.options.relay.e2e, this.options.wss.maxFrameBytes),
        ...(this.options.historyPage === undefined ? {} : { snapshotMaxMessages: this.options.historyPage.openingMaxMessages ?? this.options.historyPage.maxMessages }),
      }
      return { options, spec: Desktop.resolveOptions(options, Date.now) }
    })
    const trust = { pairId: route === undefined ? deviceRelayPairId(record) : id<'harmony-relay-pair'>(route.offer.routeId), epoch: route?.offer.routeEpoch ?? record.epoch, role: 'desktop' as const, audience: record.audience, credentialId: id<'harmony-device-credential'>(record.desktopCredentialId), expiresAt: route?.offer.expiresAt ?? Date.now() + this.options.routingTtlMs }
    const selection = route === undefined ? { paired: record } : { route }
    const historyPage = (() => {
      if (this.options.historyPage === undefined) return undefined
      return { ...spec.snapshot, maxMessages: this.options.historyPage.maxMessages,
      targetBytes: this.options.historyPage.targetBytes, ...(this.options.historyPage.turnWindow === undefined ? {} : { turnWindow: this.options.historyPage.turnWindow }) }
    })()
    const openRelay = () => openDesktopWssPorts(this.options.wss, trust, prepared.signer, record.phonePublicSpki)
    const openLan = async (lan: NonNullable<DeviceCommandOptions['lan']>) => {
      const ports = await openDesktopLanPorts(lan, this.options.wss, trust, prepared.signer, record.phonePublicSpki)
      if (ports.endpoints === undefined) return ports
      let stop = () => Promise.resolve()
      try {
        stop = startDesktopEndpointPublisher(this.options.wss, trust, prepared.signer, ports.endpoints,
          this.options.relay.maxChallengeTtlMs, () => this.ctx.logger('harmony-device').warn('Desktop endpoint publication unavailable'))
        const reverse = ports.reverse
        const stopReverse = reverse === undefined ? () => Promise.resolve() : subscribeDesktopReverse(this.options.wss, trust, prepared.signer,
          record.phonePublicSpki, this.options.relay.maxChallengeTtlMs, reverse, () => this.ctx.logger('harmony-device').warn('Reverse WLAN rendezvous unavailable'))
        return { ...ports, lan: { open: async (signal: AbortSignal) => {
          const socket = await ports.lan.open(signal)
          await stopReverse()
          return socket
        }, close: async () => {
          const results = await Promise.allSettled([stopReverse(), stop(), ports.lan.close()])
          if (results.some(result => result.status === 'rejected')) throw new Error('desktop endpoint cleanup failed')
        } } }
      } catch (error) { await Promise.all([stop(), ports.lan.close()]); throw error }
    }
    const openPorts = () => lan === undefined ? openRelay() : { listeners: [() => openLan(lan), openRelay], reconnectMs: this.options.reconnectMs, peerIdleMs: lan.peerIdleMs, relayHeartbeatTimeoutMs: lan.relayHeartbeatTimeoutMs }
    const interactions = new DeviceInteractionAccess(prepared.context)
    await deviceCommandStep('relay-provider', () => prepared.context.provide('harmonyRelayLifecycle', this.relay = new DeviceBindingDesktopRelay(prepared.owner, provider, { ...selection, desktopId: record.desktopId, interactions: async (request, active) => {
      const consent = await this.interactionConsent.authorize(record.signature)
      return interactions.request(request, () => active() && consent())
    }, onInteractionPoll: poll => { this.lastInteractionPoll = poll }, onSelected: sessionId => notifier.follow(id<'SessionId'>(sessionId)), ...(historyPage === undefined ? {} : { historyPage }), ...(prepared.workspace === undefined ? {} : { workspace: prepared.workspace, traceWorkspaceRequests: this.options.workspace?.traceRequests === true }), pushRegistration: { register: async (binding, token) => { await prepared.push.register(binding, token, Date.now()); return { outcome: 'registered' as const, epoch: binding.epoch } } }, isRouteCurrent: async () => route === undefined ? JSON.stringify(await prepared.owner.publicRecord(this.authority)) === JSON.stringify(record) : JSON.stringify(await prepared.routes.current(this.authority)) === JSON.stringify(route), trust, policy: this.options.relay, limits: spec.limits, openPorts })))
    let stopProduct: (() => Promise<void>) | undefined
    await deviceCommandStep('product-activate', async () => { const product = prepared.context.plugin(Desktop, options); stopProduct = () => product.dispose(); await product; if (this.closed) throw new Error('device startup cancelled'); this.product = stopProduct }, [() => stopProduct?.(), () => this.clear(route === undefined && this.automatic !== undefined)])
  }
  private async approve(invocation: CommandInvocation, question: string): Promise<boolean> { const answer = await this.ctx.userQuestions.ask({ agent: invocation.agent, signal: invocation.signal, questions: [{ id: 'harmony-device', header: 'Harmony device', question, options: [{ label: 'Deny' }, { label: 'Allow' }] }] }); invocation.signal.throwIfAborted(); return !this.closed && answer.answers.length === 1 && answer.answers[0]?.id === 'harmony-device' && answer.answers[0].selected.length === 1 && answer.answers[0].selected[0] === 'Allow' && answer.answers[0].custom === undefined }
  private async prepare(): Promise<Prepared> {
    if (this.prepared !== undefined) return this.prepared
    let signer: DesktopIdentitySigner
    try { signer = await DesktopIdentitySigner.open(this.ctx, this.authority, this.authority, this.options.identityAlias, new WindowsCurrentUserProtection({ timeoutMs: this.options.identityProtectionTimeoutMs })) }
    catch (error) { throw new DeviceCommandPreparationError('identity-open', error) }
    let selected: Prepared | undefined
    const fork = this.ctx.plugin({ name: 'harmony-device-local-owner', inject: commandServices(this.options), apply: inner => {
      const policy: DeviceBindingPolicy = { desktopId: this.options.desktopId, profileId: 'desktop', deviceId: this.options.deviceId, identityAlias: this.options.phoneIdentityAlias, audience: this.options.audience, enrollmentTtlMs: this.options.enrollmentTtlMs, connectionTtlMs: this.options.connectionTtlMs, challengeTtlMs: this.options.challengeTtlMs, maxChallenges: this.options.maxChallenges, maxCatalogRows: this.options.maxCatalogRows, maxPublicBytes: this.options.maxPublicBytes }
      const storage = new CredentialDeviceBindingStorage(inner, policy.desktopId, policy.deviceId), owner = new DeviceBindingOwner(this.authority, policy, storage, signer, deviceProfileSessionPorts(inner), Date.now, { id: randomUUID, nonce: () => randomBytes(32).toString('base64url') }, { after: (ms, callback) => { const timer = setTimeout(callback, ms); return () => clearTimeout(timer) } })
      inner.effect(() => storage.onChange(() => owner.invalidate(this.authority))); inner.effect(() => () => owner.close())
      const routes = new DeviceRouteOwner(this.authority, 'desktop', async () => { const record = await owner.publicRecord(this.authority); if (record === null) throw new Error('device binding absent'); return record }, new CredentialDeviceRouteStorage(inner, policy.desktopId, policy.deviceId), signer, nodeE2EPrimitives, Date.now, { id: randomUUID, nonce: () => randomBytes(32).toString('base64url') })
      inner.effect(() => () => routes.close())
      let workspace: DeviceWorkspaceAccess | undefined
      if (this.options.workspace !== undefined) {
        if (inner.get('clientModules') === undefined) throw new Error('standard workspace requires Client Modules')
        const { shell, ...workspaceLimits } = this.options.workspace
        workspace = new DeviceWorkspaceAccess(inner, this.authority, owner, { ...workspaceLimits, ...(shell === undefined ? {} : { shell }) }, Date.now,
          { after: (ms, callback) => { const timer = setTimeout(callback, ms); return () => clearTimeout(timer) } }, this.workspaceConsent)
        inner.effect(() => () => workspace?.close())
      }
      const push = new DevicePushRegistration(inner, policy.desktopId, policy.deviceId), sender = new DevicePushSender(inner, policy.desktopId, policy.deviceId)
      selected = { context: inner, owner, routes, signer, storage, push, sender, ...(workspace === undefined ? {} : { workspace }), dispose: () => fork.dispose() }
    } })
    try { await fork; if (selected === undefined || this.closed) throw new Error('device owner unavailable'); this.prepared = selected; return selected }
    catch (error) { try { await fork.dispose() } finally { signer.close() }; throw new DeviceCommandPreparationError('owner-create', error) }
  }
  private pair(route: DeviceRoute) { return { pairId: route.offer.routeId, desktopPublicSpki: route.offer.binding.desktopPublicSpki, phonePublicSpki: route.offer.binding.phonePublicSpki, epoch: route.offer.routeEpoch, expiresAt: route.offer.expiresAt, revoked: false } }
  private async closeNotifier(): Promise<void> { const notifier = this.notifier; this.notifier = undefined; await notifier?.service.close() }
  private async clear(keepNotifier = false): Promise<void> { const product = this.product, prepared = this.prepared; this.product = undefined; this.relay = undefined; this.prepared = undefined; this.offered = false; const results = await Promise.allSettled([product?.(), prepared?.dispose(), keepNotifier ? undefined : this.closeNotifier()]); prepared?.signer.close(); if (results.some(result => result.status === 'rejected')) throw new Error('device product cleanup failed') }
  private async cancelWorkspaceApproval(): Promise<void> {
    const pending = this.workspaceApproval
    if (pending === undefined) return
    pending.controller.abort()
    await pending.settled
  }
  async run(original: CommandInvocation): Promise<CommandResult> {
    const parts = original.rawInput.trim().match(/^(\S*)(?:\s+([\s\S]*))?$/), verb = parts?.[1] || 'status', raw = parts?.[2]?.trim() ?? ''
    const stopConnection = raw === '' && (verb === 'stop' || verb === 'route-stop')
    const stopWorkspace = raw === '' && verb === 'workspace-stop'
    const stopping = stopConnection || stopWorkspace
    const peer = this.ctx.invocation?.peer, agent = original.agent
    if (this.closed || this.stopping || this.busy && !stopConnection && !(stopWorkspace && this.workspaceApproval !== undefined) || this.ctx.get('profileContext')?.name !== 'desktop' || peer !== undefined && peer !== this.ctx.connection.browserPeer || this.ctx.agents.get(agent.id) !== agent || agent.session.header.origin === 'subagent') return { kind: 'error', text: 'Device binding requires a live root conversation in the local desktop profile.' }
    if (new TextEncoder().encode(raw).length > this.options.maxPublicBytes) return { kind: 'error', text: 'Public device input exceeds the configured capacity.' }
    const approval = (verb === 'workspace-allow' || verb === 'workspace-remember') && raw === '' ? { controller: new AbortController(), completion: Promise.withResolvers<void>() } : undefined
    const signals = [original.signal, this.lifetime.signal]
    if (approval !== undefined) signals.push(approval.controller.signal)
    const invocation = { ...original, signal: AbortSignal.any(signals) }, sessionId = agent.session.id
    const result = (state: string, publicResult?: unknown, relayPair?: unknown): CommandResult => ({ kind: 'success', text: JSON.stringify({
      profileId: 'desktop', sessionId, state,
      ...(verb === 'status' && state === 'bound' && this.automatic !== undefined ? { savedConnectionReady: true } : {}),
      ...(publicResult === undefined ? {} : { publicResult }),
      ...(relayPair === undefined ? {} : { relayPair }),
    }) })
    if (approval !== undefined) this.workspaceApproval = { controller: approval.controller, settled: approval.completion.promise }
    if (stopping) this.stopping = true
    else this.busy = true
    try {
      invocation.signal.throwIfAborted()
      if (stopping) await this.cancelWorkspaceApproval()
      if (verb === 'status' && raw === '') { const store = this.prepared?.storage ?? new CredentialDeviceBindingStorage(this.ctx, this.options.desktopId, this.options.deviceId), value = await store.read(), record = value === null ? null : deviceBindingSchema.parse(JSON.parse(value)); return result((() => {
        if (record?.revoked) return 'revoked'
        if (this.product !== undefined) {
          return this.relay?.terminalState === undefined ? 'transport-started' : 'transport-' + this.relay.terminalState
        }
        if (this.offered) return 'offered'
        return record === null ? 'not-bound' : 'bound'
      })()) }
      if (['workspace-status', 'workspace-allow', 'workspace-remember', 'workspace-stop'].includes(verb) && raw === '') {
        const consent = this.workspaceConsent
        if (this.options.workspace === undefined || consent === undefined) return { kind: 'error', text: 'Standard workspace is not enabled in this deployment.' }
        let workspace = this.prepared?.workspace
        if (verb === 'workspace-allow') {
          const original = this.relay?.workspaceLease
          if (!await this.approve(invocation, 'Allow the paired phone to use standard Web workspace APIs for this desktop profile for up to ' + this.options.workspace.ttlMs + 'ms? If the phone is connected, this access ends when its current encrypted connection ends. This includes global settings, project paths, visible Sessions and newly enabled standard plugins. The phone stays a revocable non-owner; owner-only routes and approvals remain denied.')) return { kind: 'error', text: 'Workspace access was not approved.' }
          workspace = (await this.prepare()).workspace
          if (workspace === undefined) throw new Error('workspace provider unavailable')
          const lease = this.relay?.workspaceLease
          if (original !== undefined && lease !== original) return { kind: 'error', text: workspaceReapproval }
          await workspace.allow(this.authority, invocation.signal, lease)
        } else if (verb === 'workspace-remember') {
          const prepared = await this.prepare(), record = await prepared.owner.publicRecord(this.authority)
          workspace = prepared.workspace
          if (workspace === undefined || record === null || record.revoked) return { kind: 'error', text: 'Pair this phone before remembering workspace access.' }
          if (await consent.read() !== record.signature) {
            if (!await this.approve(invocation, 'Remember standard Web workspace access for this paired phone until you stop the grant or revoke the pairing? This includes desktop plugin settings, project paths and visible Sessions on each authenticated connection.')) return { kind: 'error', text: 'Workspace access was not approved.' }
            const current = await prepared.owner.publicRecord(this.authority)
            if (current === null || current.revoked || current.signature !== record.signature) return { kind: 'error', text: 'The phone pairing changed. Confirm access for the current phone.' }
            await workspace.revoke(this.authority)
            invocation.signal.throwIfAborted()
            await consent.write(record.signature)
          }
          await workspace.restore(this.authority)
        } else if (stopWorkspace) {
          const [active, saved] = await Promise.allSettled([workspace?.revoke(this.authority), consent.write(undefined)])
          if (saved.status === 'rejected') return { kind: 'error', text: 'Workspace access stopped in this process. The saved permission could not be confirmed cleared. Retry Stop workspace grant.' }
          if (active.status === 'rejected') return { kind: 'error', text: 'The saved workspace permission was cleared, but workspace cleanup failed.' }
        } else {
          if (workspace === undefined && await consent.read() !== undefined) workspace = (await this.prepare()).workspace
          await workspace?.restore(this.authority)
        }
        const status = workspace?.status(this.authority) ?? { enabled: false, expiresAt: null }
        return result(status.enabled ? 'workspace-enabled' : 'workspace-disabled', status)
      }
      if (verb === 'start') {
        const phone = z.object({ identityAlias: alias, publicSpki: z.string(), credentialId: z.string() }).strict().parse(JSON.parse(raw)); if (phone.identityAlias !== this.options.phoneIdentityAlias || !await this.approve(invocation, 'Use only the existing identities to prepare device binding for all current and future visible Sessions in desktop? Other profiles and arbitrary Host APIs remain denied.')) return { kind: 'error', text: 'Device binding was not approved or original phone alias did not match.' }
        const prepared = await this.prepare(), offer = await prepared.owner.offer(this.authority, phone); this.offered = true; return result('offered', offer)
      }
      if (verb === 'confirm') { const prepared = this.prepared; if (prepared === undefined || !this.offered) throw new Error('device offer absent'); const record = await prepared.owner.confirm(this.authority, JSON.parse(raw), async () => this.approve(invocation, 'Persist this original device binding for all current and future visible desktop Sessions, until explicit revocation? Connections still require fresh short-lived proofs and tickets; no model is invoked.')); this.offered = false; return result('bound', record) }
      if (verb === 'route-start' && raw === '') { if (this.product !== undefined) return { kind: 'error', text: 'Stop the previous transport before preparing another route window.' }; const prepared = await this.prepare(), ttl = Math.min(this.options.routingTtlMs, this.options.connectionTtlMs, 1800000); if (!await this.approve(invocation, 'Prepare one new original-key relay window for at most ' + ttl + 'ms? The phone must approve and sign the exact route separately. No network or model is started.')) return { kind: 'error', text: 'Route window was not approved.' }; return result('route-offered', await prepared.routes.offer(this.authority, ttl)) }
      if (verb === 'route-confirm') { const prepared = await this.prepare(), route = await prepared.routes.confirm(this.authority, JSON.parse(raw)); return result('route-ready', route, this.pair(route)) }
      if ((verb === 'directory' || verb === 'route-status') && raw === '') { const prepared = await this.prepare(), route = await prepared.routes.current(this.authority); return route === null ? result('route-required') : result('route-ready', route, this.pair(route)) }
      if (stopConnection) {
        if (this.automatic !== undefined) { await this.automatic.stop(); return result('stopped') }
        if (this.offered && this.prepared !== undefined) await this.prepared.owner.cancelOffer(this.authority)
        const raw = await new CredentialDeviceBindingStorage(this.ctx, this.options.desktopId, this.options.deviceId).read()
        let failure: unknown
        try { if (raw !== null) await (await this.prepare()).routes.retire(this.authority) } catch (error) { failure = error }
        await this.clear(); if (failure !== undefined) throw failure; return result('stopped')
      }
      if ((verb === 'connect' || verb === 'reconnect') && raw === '') {
        if (this.automatic !== undefined) { if (!await this.connectSaved()) return { kind: 'error', text: 'Pair this phone once before connecting.' }; this.startAutomatic(); return result('transport-started') }
        if (verb !== 'reconnect' && this.product !== undefined || !await this.approve(invocation, 'Open the current dual-signed finite route with fresh channel proofs and tickets? Reconnect first closes the prior local transport. It does not extend this window or submit a model task.')) return { kind: 'error', text: 'Device connection was not approved or is already active.' }
        if (verb === 'reconnect') await deviceCommandStep('transport-stop', () => this.clear())
        const prepared = await this.prepare(), record = await deviceCommandStep('binding-read', async () => { const value = await prepared.owner.publicRecord(this.authority); if (value === null || value.revoked) throw new Error('active device binding missing'); return value })
        const route = await deviceCommandStep('route-read', async () => { const value = await prepared.routes.current(this.authority); if (value === null) throw new Error('dual-signed relay route required'); return value })
        await this.openProduct(prepared, record, route)
        return result('transport-started')
      }
      if (verb === 'interaction-status' && raw === '') {
        const store = this.prepared?.storage ?? new CredentialDeviceBindingStorage(this.ctx, this.options.desktopId, this.options.deviceId)
        const value = await store.read(), record = value === null ? null : deviceBindingSchema.parse(JSON.parse(value))
        const bound = record !== null && !record.revoked, revoked = record?.revoked === true
        const consent = await this.interactionConsent.inspect(bound ? record.signature : undefined)
        const connectionMode = this.options.connectionMode
        const gatewaySupported = typeof this.ctx.typertGateway.registerRemoteEventParticipant === 'function'
        const interactionEnabled = connectionMode === 'paired' && gatewaySupported && bound && consent.matchesBinding
        const recommendedAction = (() => {
          if (!bound) return '请先在飞简与桌面之间完成配对。'
          if (connectionMode !== 'paired') return '请将桌面连接模式切换为 paired。'
          if (!gatewaySupported) return '请更新桌面 Host 后再开启手机交互。'
          return !consent.matchesBinding ? '请在桌面根会话执行 /' + this.options.commandName + ' interaction-allow，并点击 Allow。'
                : '手机交互授权已开启，无需操作。'
        })()
        return result('interaction-status', { interactionEnabled, connectionMode, gatewaySupported,
          binding: { bound, state: (() => {
            if (revoked) return 'revoked'
            return bound ? 'bound' : 'not-bound'
          })(), revoked, epoch: record?.epoch ?? null },
          consent, lastPoll: this.lastInteractionPoll, recommendedAction,
        })
      }
      if (verb === 'interaction-allow' && raw === '') {
        if (this.options.connectionMode !== 'paired') return { kind: 'error', text: 'Phone interaction requires paired connection mode.' }
        if (typeof this.ctx.typertGateway.registerRemoteEventParticipant !== 'function') return { kind: 'error', text: 'Update the desktop Host before enabling phone interaction.' }
        const prepared = await this.prepare(), record = await prepared.owner.publicRecord(this.authority)
        if (record === null || record.revoked) return { kind: 'error', text: 'Pair this phone before allowing it to answer questions and tool permission requests.' }
        if (!await this.approve(invocation, 'Allow the paired phone to read and answer live Agent questions and approve or reject individual tool operations in its selected desktop Session? The desktop can also answer. This stays enabled until you revoke it.')) return { kind: 'error', text: 'Phone interaction was not approved.' }
        const current = await prepared.owner.publicRecord(this.authority)
        invocation.signal.throwIfAborted()
        if (current?.signature !== record.signature || current.revoked) return { kind: 'error', text: 'The phone pairing changed before interaction access was granted.' }
        await this.interactionConsent.write(record.signature)
        return result('interaction-allowed')
      }
      if (verb === 'interaction-stop' && raw === '') {
        await this.interactionConsent.write(undefined)
        return result('interaction-stopped')
      }
      if (verb === 'push-configure') {
        const prepared = await this.prepare(), record = await prepared.owner.publicRecord(this.authority)
        if (record === null || record.revoked) return { kind: 'error', text: 'Pair this phone before configuring automatic push.' }
        const target: unknown = raw === '' ? undefined : JSON.parse(raw)
        if (!await this.approve(invocation, 'Use this local Huawei service-account file or supplied Push Kit bearer to send automatic notifications to the paired phone? A local file is used to sign a short-lived bearer on each send. Revoking the pairing clears the sender configuration.')) return { kind: 'error', text: 'Automatic push was not approved.' }
        await prepared.sender.configure(target, Date.now())
        return result('push-configured')
      }
      if (verb === 'push-clear' && raw === '') {
        const prepared = await this.prepare()
        await prepared.sender.clear()
        return result('push-cleared')
      }
      if (verb === 'push-status' && raw === '') {
        const prepared = await this.prepare(), record = await prepared.owner.publicRecord(this.authority)
        const sender = await prepared.sender.resolve(), token = record === null || record.revoked ? null : await prepared.push.resolve(record)
        return result('push-status', { bound: record !== null && !record.revoked, senderConfigured: sender !== null, tokenStored: token !== null, notifierSessions: this.notifier?.service.sessions() ?? [] })
      }
      if (verb === 'push-smoke') {
        const prepared = await this.prepare(), record = await prepared.owner.publicRecord(this.authority)
        if (record === null || record.revoked) return { kind: 'error', text: 'Pair this phone before sending a push smoke.' }
        const target: unknown = raw === '' ? await prepared.sender.resolve() : JSON.parse(raw)
        if (!validSystemPushTarget(target)) return { kind: 'error', text: 'Configure the Push Kit sender first or supply JSON { projectId, bearer } for this phone application.' }
        const token = await prepared.push.resolve(record)
        if (token === null) return { kind: 'error', text: 'No push token is stored for the current binding. On the phone, open the device page and enable system notifications first.' }
        if (!await this.approve(invocation, 'Send one test notification to the paired phone through Huawei Push Kit? This contacts Huawei using the selected sender configuration and the paired phone’s stored push token.')) return { kind: 'error', text: 'Push smoke was not approved.' }
        return result('push-smoke', { outcome: await sendSystemPush(target, token) })
      }
      if (verb === 'revoke' && raw === '') { if (!await this.approve(invocation, 'Durably revoke this device binding and all its current tickets? Publish the signed tombstone to the route journal separately before acknowledging relay revocation.')) return { kind: 'error', text: 'Device revocation was not approved.' }; const prepared = await this.prepare(); const retired = await Promise.allSettled([prepared.routes.retire(this.authority), prepared.owner.revoke(this.authority), prepared.push.clear(), prepared.sender.clear(), this.interactionConsent.write(undefined)]); if (retired.some(item => item.status === 'rejected')) { await this.clear(); throw new Error('device revocation outcome unknown') }; const record = await prepared.owner.publicRecord(this.authority); if (record === null) throw new Error('device tombstone unavailable'); await this.clear(); return result('revoked', record) }
      return { kind: 'error', text: 'Use status, start, confirm, route-start, route-confirm, route-status, directory, connect, reconnect, stop, revoke, push-configure, push-clear, push-status, push-smoke, interaction-status, interaction-allow, interaction-stop, workspace-status, workspace-allow, workspace-remember or workspace-stop.' }
    } catch (error) {
      if (verb === 'workspace-allow' && error instanceof WorkspaceError && error.code === 'workspace-grant-required') return { kind: 'error', text: workspaceReapproval }
      return { kind: 'error', text: deviceCommandFailure(error, invocation.signal.aborted) }
    }
    finally {
      if (stopping) this.stopping = false
      else this.busy = false
      if (approval !== undefined) {
        this.workspaceApproval = undefined
        approval.completion.resolve()
      }
    }
  }
  async close(): Promise<void> { this.closed = true; this.lifetime.abort(); await this.cancelWorkspaceApproval(); const first = await Promise.allSettled([this.automatic?.stop()]); const last = await Promise.allSettled([this.clear()]); if ([...first, ...last].some(value => value.status === 'rejected')) throw new Error('device connection shutdown failed') }
}
/** @param ctx - original local profile services. @param candidate - default-disabled explicit deployment. @returns after registering only the human command; does not open identities, storage, sockets or models. */
export async function apply(ctx: Context, candidate: unknown = { enabled: false }): Promise<void> {
  if (z.object({ enabled: z.literal(false).optional() }).strict().safeParse(candidate).success) return
  const options = settings.parse(candidate); validateDesktopWssPolicy(options.wss); validatePairedRelayPolicy(options.relay)
  if (options.audience !== options.wss.host || options.challengeTtlMs > options.relay.maxChallengeTtlMs || options.lan !== undefined && options.connectionMode !== 'paired') throw new Error('device command policy denied')
  if (options.workspace !== undefined && (Math.ceil(options.workspace.wire.maxChunkBytes * 4 / 3) + 256 > options.relay.e2e.maxPlaintextBytes
    || options.workspace.wire.maxRequestBytes > options.relay.e2e.maxPlaintextBytes)) throw new Error('workspace messages exceed device envelope capacity')
  await ctx.inject(commandServices(options), inner => { if (inner.profileContext.name !== 'desktop') throw new Error('device command requires desktop profile'); const command = new DeviceCommand(inner, options); inner.effect(() => () => command.close()); inner.effect(() => inner.commands.register({ name: options.commandName, description: 'Bind the original phone to visible desktop Sessions', input: { hint: 'status | start <public JSON> | confirm <signed JSON> | route-start | route-confirm <signed JSON> | route-status | connect | stop | revoke | push-configure <JSON> | push-clear | push-status | push-smoke [JSON] | interaction-status | interaction-allow | interaction-stop' }, recordInput: false, handler: invocation => command.run(invocation) })); command.startAutomatic() })
}
