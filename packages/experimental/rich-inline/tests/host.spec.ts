/** Host logic with real tool registry and JSON ledger; Session transport is a controlled unit double. */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import SessionStore, { SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { Session, SessionEvent, UserMessage } from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { SessionQueryError, type SessionObservation } from '@deepseek-ai/dsh-session-query'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { createAssistantMessage, createToolResultMessage, createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import { afterEach, describe, expect, it, vi } from 'vitest'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import TypertGateway from '@deepseek-ai/dsh-api-gateway'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import type { RemoteAccessBinding } from '@deepseek-ai/dsh-api-remote-access'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import RichInline from '../src/host/index.ts'
import { syncedValues } from '../../../client/modules/src/config-projection.ts'
import { liveConfig } from '../../../settings/settings/tests/live-config.ts'
import type { RichActionId, RichBlockId, RichInvokeRequest } from '../src/shared/types.ts'
import type { RichSessionRecord } from '../src/host/ledger.ts'
import { richMarkerIds } from '../src/shared/validate.ts'
import { RICH_MAX_CONTENT_BYTES, RICH_MAX_INPUT_BYTES } from '../src/shared/limits.ts'
import { authoredBlockId } from '../src/shared/authored.ts'
import { legacyContent } from '../src/host/legacy.ts'
import { offloadRichSources } from '../src/host/source.ts'
import type { SessionPromptRequest } from '@deepseek-ai/dsh-api-session-controller/types'

it('projects every Client-facing field through the Host volatile schema', () => {
  const resolved = RichInline.Config({})
  expect(resolved.pollIntervalMs.get()).toBe(1000)
  expect(resolved.activePresets.get()).toEqual([])
  expect(resolved.compactLiveProcess.get()).toBe(true)
  expect(resolved.htmlQuestions.get()).toBe(true)
  expect(resolved.theme.get()).toBe('cyber')
  expect(syncedValues(RichInline.Config, resolved, '@deepseek-ai/dsh-rich-inline')).toEqual({
    activePresets: [],
    pollIntervalMs: 1000,
    compactLiveProcess: true,
    htmlQuestions: true,
    theme: 'cyber',
  })
})

const modelSelection = { provider: 'unit', model: 'unit' }
const resources: { ctx: Context; root: string; remove: boolean }[] = []
declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    'rich-fixture': { readonly kind: 'rich-fixture' }
  }
}
afterEach(async () => {
  for (const owned of resources.splice(0).reverse()) {
    await owned.ctx.fiber.dispose()
    if (owned.remove) {
      expect(owned.root.startsWith(join(tmpdir(), 'dsh-rich-host-'))).toBe(true)
      await rm(owned.root, { recursive: true, force: true })
    }
  }
})
/** Profile input before schema resolution wraps the live fields. */
type ProfileConfig = NonNullable<Parameters<typeof RichInline.Config>[0]>
const limits = { maxContentBytes: 2_097_152, maxInputBytes: 131_072, maxFileBytes: 10_485_760,
  maxBlocksPerSession: 128, maxActionsPerSession: 2_000, dispatchRetryDelayMs: 20, maxDispatchAttempts: 3, maxAutoRepairAttempts: 2,
  maxFormatRepairAttempts: 1, sourceOffloadMinBytes: 4_096, sourceReadMaxChars: 8_192, recoveryPageSize: 128, theme: 'cyber', accent: 'blue' } satisfies ProfileConfig

async function harness(root?: string, seed: readonly SessionEvent[] = [], config: Partial<ProfileConfig> = {},
  options: {
    live?: boolean
    preset?: string
    remote?: boolean
    origin?: 'subagent'
    sessionId?: SessionId
    beforeRichMount?: (ctx: Context, session: Session) => void
  } = {}) {
  const dir = root ?? await mkdtemp(join(tmpdir(), 'dsh-rich-host-'))
  const ctx = new Context()
  if (options.preset !== undefined) ctx.provide('agentPresets', { composedPreset: () => options.preset } as never)
  resources.push({ ctx, root: dir, remove: root === undefined })
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root: dir })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)
  const session = ctx.sessions.create(options.sessionId ?? SessionId('session-rich-unit'), { seed, ...(options.origin ? { meta: { origin: options.origin } } : {}) })
  const pending: UserMessage[] = []
  const nextStep: UserMessage[] = []
  for (const event of seed) {
    if (event.type === 'agent/inbox/spliced') pending.splice(event.data.start, event.data.removedCount ?? 0, ...event.data.inserted)
  }
  const unsupported = (): never => { throw new Error('unit harness does not implement this inbox mutation') }
  const agent: Agent = { id: session.id, ctx, session, options: {}, status: 'idle',
    model: { current: () => modelSelection, select: unsupported },
    inbox: { nextTurn: pending, nextStep, clear: () => { pending.length = 0; nextStep.length = 0 },
      append: unsupported, prepend: unsupported, replace: unsupported, splice: unsupported,
      remove: (id) => { const index = pending.findIndex(message => message.id === id); if (index < 0) return false; pending.splice(index, 1); session.append('agent/inbox/spliced', { target: 'next-turn', start: index, removedCount: 1, inserted: [], outcome: 'canceled' }); return true } },
    followup: (message) => { pending.push(message); session.append('agent/inbox/spliced', { target: 'next-turn', start: pending.length - 1, inserted: [message] }) },
    steer: (message) => { nextStep.push(message); session.append('agent/inbox/spliced', { target: 'next-step', start: nextStep.length - 1, inserted: [message] }) },
    inject: unsupported, send: unsupported, cancel: unsupported,
    whenIdle: () => Promise.resolve(), runMaintenance: task => task(new AbortController().signal),
  }
  await ctx.agents.register(agent)
  const prompts: SessionPromptRequest[] = []
  const resolved = vi.fn(async () => ({ agent }))
  const prompt = vi.fn(async (request: SessionPromptRequest) => {
    if (!pending.some(message => message.source.kind === 'user' && 'rpcId' in message.source && message.source.rpcId === request.requestId)) {
      prompts.push(request)
      agent.followup(createUserMessage({ content: [{ type: 'text', text: request.content.filter(part => part.type === 'text').map(part => part.text).join('') }], source: { kind: 'user', rpcId: request.requestId } }))
    }
    return { accepted: true }
  })
  ctx.provide('sessionController', { resolveAgent: resolved, prompt } as never)
  ctx.provide('sessionQuery', {
    observeSession: async (): Promise<Pick<SessionObservation, 'header' | 'events' | 'inheritedEventCount' | typeof Symbol.dispose>> => ({
      header: session.header, events: session.snapshotEvents(), inheritedEventCount: session.inheritedEventCount, [Symbol.dispose]() {},
    }),
  } as never)
  const flush = vi.fn(async () => {})
  ctx.provide('sessionPersistence', { flush } as never)
  if (options.remote === true) await ctx.plugin(TypertRegistry)
  else ctx.provide('typert', {} as never)
  ctx.provide('attachments', {} as never)
  ctx.provide('fileUploads', {} as never)
  options.beforeRichMount?.(ctx, session)
  // A Loader entry lets a test edit the profile configuration the way the Plugins page theme picker does.
  const live = options.live === true ? await liveConfig(ctx, RichInline, { ...limits, ...config }) : undefined
  const owner = live?.fiber ?? await ctx.plugin(RichInline, { ...limits, ...config })
  const host = ctx.richInline
  const assemble = async () => {
    const signal = new AbortController().signal
    const toolSet = await ctx.tools.resolve({ agent, modelSelection, signal })
    try {
      return await ctx.systemPrompt.assemble({ scope: agent, agent, modelSelection, signal, toolSet })
    } finally {
      toolSet.dispose()
    }
  }
  const tool = async (name: string, args: Record<string, unknown>, admitted = true, ptc = false) => {
    const callId = ToolCallId(`unit-${randomUUID()}`)
    const argumentsJson = JSON.stringify(args)
    const signal = new AbortController().signal
    const toolSet = admitted ? await ctx.tools.resolve({ agent, modelSelection, signal }) : undefined
    try {
      session.append('tool/call', { turn: 1, step: 1, callId, name, arguments: argumentsJson })
      const batch = await ctx.tools.execute({
        agent, signal, calls: [{ type: 'tool-call', id: callId, name, arguments: argumentsJson }],
        ...toolSet === undefined ? {} : { toolSet },
      })
      const result = batch.results[0]?.result
      if (result === undefined) throw new Error('Executor omitted the fixture tool result')
      if (ptc) {
        session.append('tool/ptc-dispatch', { rootCallId: callId, parentCallId: callId, subCallId: callId, name,
          arguments: args, content: result.content, isError: result.isError })
      } else {
        session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({ callId, content: result.content, isError: result.isError }),
          ...result.meta === undefined ? {} : { meta: result.meta } }, { surfaceOp: 'append' })
      }
      return result
    } finally {
      toolSet?.dispose()
    }
  }
  const publish = async (blockId?: RichBlockId, values: Record<string, unknown> = {}, stateSchemaVersion = 1) => {
    const result = await tool('rich_inline_publish', { html: '<div id="any"><form><input name="last"><button>Submit</button></form></div>',
      css: '#any{display:grid;animation:pulse 1s}', js: 'window.rich.bindForm(document.querySelector("form"))', fallbackText: 'Arbitrary form fallback', stateSchemaVersion, values,
      ...blockId === undefined ? {} : { blockId } })
    expect(result.isError).toBe(false)
    const text = result.content.find(part => part.type === 'text')
    if (text?.type !== 'text') throw new Error('publish did not return its marker')
    const id = richMarkerIds(text.text)[0]
    if (id === undefined) throw new Error('marker missing')
    return id
  }
  const bind = async (id: RichBlockId) => {
    const message = createAssistantMessage({ content: [{ type: 'text', text: `Before\n\`\`\`rich-inline\n${JSON.stringify({ blockId: id })}\n\`\`\`\nAfter` }], source: { provider: 'unit', model: 'unit' } })
    session.append('assistant/message', { turn: 1, step: 1, message, stream: [] }, { surfaceOp: 'append' })
    return host.mount({ sessionId: session.id, messageId: message.id, blockId: id })
  }
  const claim = async () => {
    await vi.waitFor(() =>{  expect(pending.length).toBeGreaterThan(0) })
    const message = pending.shift()!
    session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] })
    session.append('turn/start', { turn: 1 })
    session.append('user/message', message, { surfaceOp: 'append' })
    return message
  }
  return { ctx, dir, session, agent, host, prompts, prompt, resolved, flush, owner, live, assemble, tool, publish, bind, claim }
}

describe('Remote Session access', () => {
  it('checks Session grants before dispatch and rejects a mount attributed to another Session', async () => {
    const h = await harness(undefined, [], {}, { remote: true })
    const mounted = await h.bind(await h.publish())
    await h.ctx.plugin(RemoteAccess)
    await h.ctx.plugin(TypertGateway)
    h.ctx.effect(() => h.ctx.typert.register({
      package: '@fixture/rich-remote', face: 'host', schemas: [], model: { services: [], events: [], objects: [] },
      invocations: ['snapshot', 'dispose'].map(method => ({
        id: `@fixture/rich-remote/${method}`, service: 'richInline', namespace: 'richInline', method,
        invocation: { kind: 'direct' },
        parameters: [{ name: 'request', wire: 'request', source: 'json', codec: { mode: 'src-json' } }],
        result: { mode: 'src-json' },
      })),
    }))
    const actions = ['richInline/snapshot', 'richInline/dispose'] as const
    let held: readonly RemoteAccessBinding[] = []
    h.ctx.effect(() => h.ctx.remoteAccess.registerPolicy('rich-fixture', { bindings: () => held }))
    const peer = new Peer(h.ctx, { principal: { kind: 'rich-fixture' }, interactions: 'none' })
    const request = { sessionId: h.session.id, mountId: mounted.mountId }
    const call = (method: string, value = request) => h.ctx.typertGateway.invoke({
      namespace: 'richInline', method, args: { request: value }, peer,
    })
    held = [{ role: { name: 'global-only', resource: 'global', actions }, resource: { kind: 'global' } }]
    await expect(call('snapshot')).rejects.toMatchObject({ code: 'remote-access/denied' })
    held = [{ role: { name: 'own-session', resource: 'session', actions }, resource: { kind: 'session', id: h.session.id } }]
    await expect(call('snapshot')).resolves.toMatchObject({ scope: { sessionId: h.session.id } })
    const foreign = { ...request, sessionId: SessionId('foreign-session') }
    await expect(call('snapshot', foreign)).rejects.toMatchObject({ code: 'remote-access/denied' })
    held = [{ role: { name: 'foreign-session', resource: 'session', actions }, resource: { kind: 'session', id: foreign.sessionId } }]
    await expect(call('snapshot', foreign)).rejects.toThrow('MOUNT_SESSION_MISMATCH')
    await expect(call('dispose', foreign)).rejects.toThrow('MOUNT_SESSION_MISMATCH')
    expect(await h.host.snapshot(request)).toEqual(mounted.snapshot)
    const mountMethods = remoteMethods(h.host).filter(method => method.method !== 'appearance' && method.method !== 'taskUsage')
    expect(mountMethods).toHaveLength(10)
    for (const method of mountMethods) expect(method.resources?.session?.(request)).toBe(h.session.id)
    await peer.dispose()
    await expect(call('snapshot')).rejects.toMatchObject({ code: 'gateway/peer-disposed' })
  })
})

describe('task usage and scoped source reads', () => {
  it('reads historical source outside authoring modes before mount and preserves audit-only usage', async () => {
    const h = await harness(undefined, [], { sourceOffloadMinBytes: 1, sourceReadMaxChars: 20, activePresets: ['lumina'] }, { preset: 'standard' })
    const code = { key: 'source', html: '<p>Synthetic KWS waveform</p>', css: '', js: 'window.localThreshold = 0.5',
      fallbackText: 'KWS waveform', stateSchemaVersion: 1, values: { threshold: 0.5 } }
    const message = createAssistantMessage({ content: [{ type: 'text', text: '```rich-html\n' + JSON.stringify(code) + '\n```' }],
      source: { provider: 'fixed', model: 'fixed' } })
    h.session.append('assistant/message', { turn: 1, step: 1, message, stream: [], usage: { inputTokens: 10, outputTokens: 5 } }, { surfaceOp: 'append' })
    expect(offloadRichSources(h.session, h.session.snapshotEvents(), 1)).toBe(1)
    const event = h.session.snapshotEvents().findLast(item => item.type === 'rich-inline/source-offload')
    if (event?.type !== 'rich-inline/source-offload' || event.data.targets[0] === undefined) throw new Error('missing declaration')
    const request = { sourceRef: event.data.targets[0].sourceRef, field: 'js', offset: 0, length: 20 }
    expect((await h.tool('rich_inline_read', request)).isError).toBe(false)
    expect((await h.tool('rich_inline_read', { ...request, length: 21 })).isError).toBe(true)
    const mounted = await h.host.mount({ sessionId: h.session.id, messageId: message.id, blockId: authoredBlockId(message.id, code.key) })
    expect(mounted.snapshot.manifest.js).toBe(code.js)
    const events = h.session.snapshotEvents()
    expect(await h.host.taskUsage(h.session.id)).toMatchObject({ settlements: 1, uncachedInputTokens: { reported: 10, missing: 0 },
      cacheReadTokens: { reported: null, missing: 1 }, cost: null, qualityScore: null })
    expect(h.session.snapshotEvents()).toEqual(events)
  })
})

function intent(mounted: Awaited<ReturnType<RichInline['mount']>>, actionId = brandString<RichActionId>(`action-${randomUUID()}`)): RichInvokeRequest {
  return { sessionId: mounted.snapshot.scope.sessionId, mountId: mounted.mountId, actionId, actionName: 'submit', targetActionId: null, expectedDataRevision: mounted.snapshot.dataRevision,
    values: { text: 'last-key' }, fileGrants: [], draft: { baseRevision: mounted.snapshot.draft.draftRevision, stateSchemaVersion: 1, fields: { text: 'last-key' }, dirty: ['text'] } }
}

describe('bounded final format correction', () => {
  it('logs one correction, removes tools, denies forged tool execution, and never retries on historical mounting', async () => {
    const h = await harness()
    let executions = 0
    h.ctx.tools.register(defineTool({ name: 'business_operation', description: 'Count executions', parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      execute: async () => { executions++; return 'Executed' } }))
    h.session.append('turn/start', { turn: 1 })
    h.session.append('user/message', createUserMessage({ content: [{ type: 'text', text: '整理桌面文件' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    const markdown = '# Desktop files\n' + '- A file\n'.repeat(70)
    const answer = createAssistantMessage({ content: [{ type: 'text', text: markdown }], source: { provider: 'unit', model: 'unit' } })
    h.session.append('assistant/message', { turn: 1, step: 1, message: answer, stream: [] }, { surfaceOp: 'append' })
    const stop = () => h.ctx.serial('agent/turn-stopping', { agent: h.agent, turn: 1, signal: new AbortController().signal })
    await stop()
    expect(h.agent.inbox.nextStep).toHaveLength(1)
    const correction = h.agent.inbox.nextStep[0]!
    expect(correction.source).toMatchObject({ kind: 'rich-inline-format' })
    expect(correction.content).toMatchSnapshot('logged format correction')
    expect((await h.assemble()).tools).toEqual([])
    const forged = await h.tool('business_operation', {}, false)
    expect(forged.isError).toBe(true)
    expect(executions).toBe(0)
    const human = createUserMessage({ content: [{ type: 'text', text: 'Start a different task.' }], source: { kind: 'user' } })
    h.ctx.emit('agent/inbox/inserted', { agent: h.agent, message: human })
    expect((await h.tool('business_operation', {})).isError).toBe(true)
    expect(executions).toBe(0)
    h.session.append('user/message', correction, { surfaceOp: 'append' })
    await stop()
    expect(h.agent.inbox.nextStep).toHaveLength(1)
    await h.host.mount({ sessionId: h.session.id, messageId: answer.id, blockId: authoredBlockId(answer.id, 'legacy') })
    expect(h.agent.inbox.nextStep).toHaveLength(1)
    h.ctx.emit('agent/inbox/claimed', { agent: h.agent, message: human, turn: 1 })
    expect((await h.assemble()).tools.some(tool => tool.name === 'business_operation')).toBe(true)
    expect((await h.tool('business_operation', {}, false)).isError).toBe(true)
    h.session.append('user/message', human, { surfaceOp: 'append' })
    expect((await h.tool('business_operation', {})).isError).not.toBe(true)
    expect(executions).toBe(1)
    h.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect((await h.assemble()).tools.some(tool => tool.name === 'business_operation')).toBe(true)
    expect((await h.tool('business_operation', {})).isError).not.toBe(true)
    expect(executions).toBe(2)
    h.ctx.emit('agent/inbox/claimed', { agent: h.agent, message: correction, turn: 2 })
    expect((await h.assemble()).tools).toEqual([])
    expect((await h.tool('business_operation', {})).isError).toBe(true)
    expect(executions).toBe(2)
    await h.owner.dispose()
    expect((await h.tool('business_operation', {})).isError).not.toBe(true)
    expect(executions).toBe(3)
  })
})

describe('data-only document updates', () => {
  it('updates confirmed values in place, preserves unsent inputs, and rejects stale writers', async () => {
    const h = await harness()
    const blockId = await h.publish(undefined, { progress: 'started' })
    const mounted = await h.bind(blockId)
    await h.host.saveDraft({ sessionId: mounted.snapshot.scope.sessionId, mountId: mounted.mountId,
      draft: { baseRevision: 0, stateSchemaVersion: 1, fields: { note: 'still editing' }, dirty: ['note'] } })
    const before = await h.host.snapshot({ sessionId: mounted.snapshot.scope.sessionId, mountId: mounted.mountId })
    const args = { blockId, expectedRenderRevision: before.manifest.renderRevision,
      expectedDataRevision: before.dataRevision, values: { progress: 'checked' }, fallbackText: 'Checked one item' }
    const updated = await h.tool('rich_inline_update', args)
    expect(updated.isError).toBe(false)
    expect(updated.meta).toMatchObject({ richInline: { kind: 'data', blockId, dataRevision: before.dataRevision + 1 } })
    const after = await h.host.snapshot({ sessionId: mounted.snapshot.scope.sessionId, mountId: mounted.mountId })
    expect(after.values).toEqual(args.values)
    expect(after.dataRevision).toBe(before.dataRevision + 1)
    expect(after.manifest).toEqual({ ...before.manifest, fallbackText: args.fallbackText })
    expect(after.pendingManifest).toBeNull()
    expect(after.draft).toEqual(before.draft)
    expect((await h.tool('rich_inline_update', args)).isError).toBe(true)
    expect((await h.tool('rich_inline_update', { ...args, expectedDataRevision: after.dataRevision, expectedRenderRevision: 999 })).isError).toBe(true)
    expect((await h.tool('rich_inline_update', { ...args, blockId: 'missing' })).isError).toBe(true)
    expect((await h.tool('rich_inline_update', { ...args, expectedDataRevision: after.dataRevision, fallbackText: ' ' })).isError).toBe(true)
    expect((await h.tool('rich_inline_update', { ...args, expectedDataRevision: after.dataRevision,
      values: { large: 'x'.repeat(limits.maxInputBytes + 1) } })).isError).toBe(true)
    expect(await h.host.snapshot({ sessionId: mounted.snapshot.scope.sessionId, mountId: mounted.mountId })).toEqual(after)
    expect(h.prompts).toEqual([])
    h.host.dispose({ sessionId: mounted.snapshot.scope.sessionId, mountId: mounted.mountId })
    const reopened = await h.host.mount({ sessionId: h.session.id, messageId: before.scope.messageId, blockId })
    expect(reopened.snapshot.values).toEqual(after.values)
    expect(reopened.snapshot.draft).toEqual(after.draft)
  })
})

describe('code-only assistant messages', () => {
  const code = { key: 'news', html: '<h1>News</h1>', css: '', js: '', fallbackText: 'News', stateSchemaVersion: 1 }
  it('holds its Session observation until a queued mount finishes', async () => {
    const h = await harness()
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const serial = Reflect.get(h.host, 'serial') as (id: SessionId, run: (record: RichSessionRecord) => Promise<void>) => Promise<void>
    const chains = Reflect.get(h.host, 'chains') as Map<SessionId, Promise<void>>
    const blocked = serial.call(h.host, h.session.id, async () => { entered.resolve(undefined); await release.promise })
    await entered.promise
    const firstTail = chains.get(h.session.id)
    const message = createAssistantMessage({ content: [{ type: 'text', text: `\`\`\`rich-html\n${JSON.stringify(code)}\n\`\`\`` }], source: { provider: 'unit', model: 'unit' } })
    h.session.append('assistant/message', { turn: 1, step: 1, message, stream: [] }, { surfaceOp: 'append' })
    let disposed = false
    const observation: SessionObservation = {
      source: 'live',
      get header() {
        if (disposed) throw new Error('observation was released before mount used it')
        return h.session.header
      },
      inheritedEventCount: h.session.inheritedEventCount,
      events: h.session.snapshotEvents(),
      cursor: SessionSeq(h.session.seq - 1),
      retain: () => { throw new Error('not used') },
      [Symbol.dispose]: () => { disposed = true },
    }
    const observe = vi.spyOn(h.ctx.sessionQuery, 'observeSession').mockResolvedValue(observation)
    const mounting = h.host.mount({ sessionId: h.session.id, messageId: message.id, blockId: authoredBlockId(message.id, code.key) })
    void mounting.catch(() => {})
    try {
      await vi.waitFor(() => { expect(chains.get(h.session.id)).not.toBe(firstTail) })
      expect(disposed).toBe(false)
      release.resolve(undefined)
      await blocked
      expect((await mounting).snapshot.manifest.html).toBe(code.html)
      expect(disposed).toBe(true)
    } finally {
      release.resolve(undefined)
      await blocked
      await mounting.catch(() => {})
      observe.mockRestore()
    }
  })
  it('commits once from settled source and recovers without replaying actions', async () => {
    const h = await harness()
    const message = createAssistantMessage({ content: [{ type: 'text', text: `\`\`\`rich-html\n${JSON.stringify(code)}\n\`\`\`` }], source: { provider: 'unit', model: 'unit' } })
    const request = { sessionId: h.session.id, messageId: message.id, blockId: authoredBlockId(message.id, code.key) }
    await expect(h.host.mount(request)).rejects.toThrow('settled')
    h.session.append('assistant/message', { turn: 1, step: 1, message, stream: [] }, { surfaceOp: 'append' })
    const first = await h.host.mount(request)
    h.host.dispose({ sessionId: first.snapshot.scope.sessionId, mountId: first.mountId })
    const second = await h.host.mount(request)
    expect(second.snapshot.manifest).toEqual(first.snapshot.manifest)
    expect(second.snapshot.actions).toEqual([])
    expect(h.prompts).toEqual([])
    const poll = await h.host.snapshotIfChanged({ sessionId: second.snapshot.scope.sessionId, mountId: second.mountId, revision: null })
    expect(poll.snapshot).not.toBeNull()
    expect((await h.host.snapshotIfChanged({
      sessionId: second.snapshot.scope.sessionId, mountId: second.mountId, revision: poll.revision,
    })).snapshot).toBeNull()
    await h.host.saveDraft({ sessionId: second.snapshot.scope.sessionId, mountId: second.mountId, draft: { baseRevision: 0, stateSchemaVersion: 1, fields: { note: 'last key' }, dirty: ['note'] } })
    expect((await h.host.snapshotIfChanged({ sessionId: second.snapshot.scope.sessionId, mountId: second.mountId, revision: poll.revision })).snapshot?.draft.fields).toEqual({ note: 'last key' })
  })
  it.each(['invalid', 'duplicate', 'interrupted'])('refuses %s publication without creating authority', async (kind) => {
    const h = await harness()
    const fence = `\`\`\`rich-html\n${JSON.stringify(code)}\n\`\`\``
    const text = kind === 'invalid' ? fence.replace('"news"', '"../bad"') : kind === 'duplicate' ? `${fence}\n${fence}` : fence
    const message = createAssistantMessage({ content: [{ type: 'text', text }], source: { provider: 'unit', model: 'unit' } })
    h.session.append('assistant/message', { turn: 1, step: 1, message, stream: [],
      ...(kind === 'interrupted' ? { interrupted: true as const } : {}) }, { surfaceOp: 'append' })
    await expect(h.host.mount({ sessionId: h.session.id, messageId: message.id,
      blockId: authoredBlockId(message.id, code.key) })).rejects.toThrow()
    expect(h.prompts).toEqual([])
  })
  it('presents old reports as HTML and honors an explicit Markdown request', async () => {
    const escaped = legacyContent('# Report\n<script>window.ran=true</script>\n\n[bad](javascript:alert(1))')
    expect(escaped.js).toBe('')
    expect(escaped.html).not.toContain('<script>')
    expect(escaped.html).not.toContain('href="javascript:')
    expect(legacyContent('| Item | Impact |\n| --- | --- |\n| Release | **High** |').html)
      .toContain('<thead><tr><th>Item</th><th>Impact</th></tr></thead><tbody><tr><td>Release</td><td><strong>High</strong></td></tr></tbody>')
    const h = await harness()
    const text = '# News report\n' + '- Original fact\n'.repeat(70)
    const message = createAssistantMessage({ content: [{ type: 'text', text }], source: { provider: 'unit', model: 'unit' } })
    h.session.append('assistant/message', { turn: 1, step: 1, message, stream: [] }, { surfaceOp: 'append' })
    const value = await h.host.mount({ sessionId: h.session.id, messageId: message.id, blockId: authoredBlockId(message.id, 'legacy') })
    expect(value.snapshot.manifest.html).toContain('<h1>News report</h1>')
    expect(value.snapshot.manifest.fallbackText).toBe(text)
    expect(h.prompts).toEqual([])
    h.session.append('user/message', createUserMessage({ content: [{ type: 'text', text: '用 Markdown 输出' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    const explicit = createAssistantMessage({ content: [{ type: 'text', text }], source: { provider: 'unit', model: 'unit' } })
    h.session.append('assistant/message', { turn: 2, step: 1, message: explicit, stream: [] }, { surfaceOp: 'append' })
    await expect(h.host.mount({ sessionId: h.session.id, messageId: explicit.id, blockId: authoredBlockId(explicit.id, 'legacy') })).rejects.toThrow('PLAIN_TEXT_REQUESTED')
  })
})

function publicationAtBytes(bytes: number, blockId?: RichBlockId) {
  const prefix = '<div aria-label="中文">'
  const suffix = '</div>'
  const base = { html: prefix + suffix, css: '', js: '', fallbackText: 'Complete UTF-8 content', stateSchemaVersion: 1, values: {},
    ...blockId === undefined ? {} : { blockId } }
  const padding = bytes - Buffer.byteLength(JSON.stringify(base))
  if (padding < 0) throw new Error('publication budget below its required fields')
  const html = prefix + '界'.repeat(Math.floor(padding / 3)) + 'a'.repeat(padding % 3) + suffix
  return { ...base, html }
}

describe('RichInline Host', () => {
  it('excludes child agents from authoring, model tool admission, direct tools and format repair', async () => {
    const parent = await harness()
    const child = await harness(undefined, [], {}, { origin: 'subagent' })
    const assembly = await child.assemble()
    expect(assembly.sections.some(section => section.name === 'rich-inline:authoring' && section.text.length > 0)).toBe(false)
    expect(assembly.contexts.some(context => context.name === 'rich-inline:output-format' && context.text.length > 0)).toBe(false)
    expect(assembly.tools.some(tool => tool.name.startsWith('rich_inline_'))).toBe(false)
    const toolSet = await child.ctx.tools.resolve({ agent: child.agent, modelSelection, signal: new AbortController().signal })
    try {
      expect(child.ctx.tools.definitions(child.agent, toolSet).some(tool => tool.name.startsWith('rich_inline_'))).toBe(false)
    } finally {
      toolSet.dispose()
    }
    for (const name of ['rich_inline_publish', 'rich_inline_read', 'rich_inline_update', 'rich_inline_complete', 'rich_inline_progress']) {
      expect((await child.tool(name, {})).isError).toBe(true)
      expect((await child.tool(name, {}, false)).isError).toBe(true)
    }
    child.session.append('turn/start', { turn: 1 })
    child.session.append('assistant/message', { turn: 1, step: 1, message: createAssistantMessage({ content: [{ type: 'text', text: '# Internal report\n' + 'Details.\n'.repeat(30) }], source: { provider: 'unit', model: 'unit' } }), stream: [] }, { surfaceOp: 'append' })
    await child.ctx.serial('agent/turn-stopping', { agent: child.agent, turn: 1, signal: new AbortController().signal })
    expect(child.agent.inbox.nextStep).toHaveLength(0)
    expect((await parent.assemble()).tools.some(tool => tool.name === 'rich_inline_publish')).toBe(true)
  })
  it('keeps standard coding output unchanged while Lumina exposes rich tools and checks final formatting', async () => {
    const h = await harness(undefined, [], { activePresets: ['lumina'] }, { preset: 'standard' })
    const standard = await h.assemble()
    expect(standard.sections.filter(section => section.text.length > 0).some(section => section.name === 'rich-inline:authoring')).toBe(false)
    expect(standard.contexts.some(context => context.name === 'rich-inline:output-format' && context.text.length > 0)).toBe(false)
    expect(standard.tools.filter(tool => tool.name.startsWith('rich_inline_')).map(tool => tool.name)).toEqual(['rich_inline_read'])
    expect((await h.tool('rich_inline_publish', { html: '<p>x</p>', css: '', js: '', fallbackText: 'x', stateSchemaVersion: 1 })).isError).toBe(true)
    h.session.append('turn/start', { turn: 1 })
    const markdown = '# Coding result\n' + 'Keep ordinary source code and Markdown.\n'.repeat(10)
    h.session.append('assistant/message', { turn: 1, step: 1, message: createAssistantMessage({ content: [{ type: 'text', text: markdown }], source: { provider: 'unit', model: 'unit' } }), stream: [] }, { surfaceOp: 'append' })
    await h.ctx.serial('agent/turn-stopping', { agent: h.agent, turn: 1, signal: new AbortController().signal })
    expect(h.agent.inbox.nextStep).toHaveLength(0)
    const lumina = await harness(undefined, [], { activePresets: ['lumina'] }, { preset: 'lumina' })
    const active = await lumina.assemble()
    expect(active.sections.find(section => section.name === 'rich-inline:authoring')?.text).toContain('You author code')
    const publish = active.tools.find(tool => tool.name === 'rich_inline_publish')
    expect(publish?.description).toContain('of an existing Rich block')
    expect(publish?.description).toContain('For a new block, emit a rich-html fenced result.')
    const update = active.tools.find(tool => tool.name === 'rich_inline_update')
    expect(update?.description).toContain('Keeps the code and unsent inputs.')
    await expect(lumina.publish()).resolves.toBeDefined()
    lumina.session.append('turn/start', { turn: 1 })
    lumina.session.append('assistant/message', { turn: 1, step: 1, message: createAssistantMessage({ content: [{ type: 'text', text: markdown }], source: { provider: 'unit', model: 'unit' } }), stream: [] }, { surfaceOp: 'append' })
    await lumina.ctx.serial('agent/turn-stopping', { agent: lumina.agent, turn: 1, signal: new AbortController().signal })
    expect(lumina.agent.inbox.nextStep).toHaveLength(1)
    const allModes = await harness(undefined, [], { activePresets: [] }, { preset: 'standard' })
    const unrestricted = await allModes.assemble()
    expect(unrestricted.sections.find(section => section.name === 'rich-inline:authoring')?.text)
      .toBe(active.sections.find(section => section.name === 'rich-inline:authoring')?.text)
    expect(unrestricted.contexts.find(context => context.name === 'rich-inline:output-format')?.text)
      .toBe(active.contexts.find(context => context.name === 'rich-inline:output-format')?.text)
    await expect(allModes.publish()).resolves.toBeDefined()
  })
  it('contributes the default authoring contract to existing and new scopes and removes it on disable', async () => {
    const h = await harness()
    for (const scope of [h.ctx, h.ctx.extend({ sessionId: 'another-session' })]) {
      const assembly = await h.ctx.systemPrompt.assemble({ scope })
      const guidance = assembly.sections.find(section => section.name === 'rich-inline:authoring')
      expect(guidance?.text).toContain('without asking the user to name a tool')
      expect(guidance?.text).toContain('Use rich_inline_update for data and rich_inline_publish for code or layout changes.')
      expect(guidance?.text).toContain('You author code; the plugin')
      expect(guidance?.text).toContain('Minimal format example')
      expect(assembly.contexts.find(context => context.name === 'rich-inline:output-format')?.text).toContain('code-only')
      expect(guidance?.text).toContain('Built-in appearance: the user selects one of several dark themes')
      expect(guidance?.text).toContain('--rich-accent-2')
      expect(guidance?.text).toContain('do not wrap the whole result in another bordered, shadowed or padded outer card')
      expect(guidance?.text).not.toContain('Active built-in appearance')
      expect(assembly.contexts.find(context => context.name === 'rich-inline:output-format')?.text)
        .toContain('Active built-in appearance: cyber (deep-space console')
      expect(assembly.contexts.find(context => context.name === 'rich-inline:output-format')?.text).toContain('accent #3dd0ff')
      expect(h.host.appearance()).toEqual({ theme: 'cyber', accent: 'blue' })
    }
    await h.owner.dispose()
    expect((await h.ctx.systemPrompt.assemble()).sections.some(section => section.name === 'rich-inline:authoring')).toBe(false)
    expect((await h.ctx.systemPrompt.assemble()).contexts.some(context => context.name === 'rich-inline:output-format')).toBe(false)
  })

  it('validates profile appearance and can disable the base sheet without disabling rich output', () => {
    expect(RichInline.Config({}).theme.get()).toBe('cyber')
    expect(RichInline.Config({}).accent).toBe('auto')
    for (const theme of ['aurora', 'neon', 'terminal', 'ember', 'dark', 'none'] as const) {
      expect(RichInline.Config({ theme, accent: 'violet' }).theme.get()).toBe(theme)
    }
    expect(RichInline.Config({ theme: 'none', accent: 'teal' }).accent).toBe('teal')
    // @ts-expect-error -- Profile YAML can contain an unsupported theme; the schema rejects it at load.
    expect(() => RichInline.Config({ theme: 'light' })).toThrow()
    // @ts-expect-error -- Profile YAML can contain an arbitrary accent string; the schema rejects it at load.
    expect(() => RichInline.Config({ accent: 'url(https://invalid.example)' })).toThrow()
  })

  it('logs the same profile appearance that the Client reads without creating an action', async () => {
    const h = await harness(undefined, [], { theme: 'none', accent: 'violet' })
    const assembly = await h.ctx.systemPrompt.assemble()
    expect(h.host.appearance()).toEqual({ theme: 'none', accent: 'violet' })
    const context = assembly.contexts.find(item => item.name === 'rich-inline:output-format')?.text
    expect(context).toContain('Built-in appearance is disabled')
    expect(context).not.toContain('Active built-in appearance')
    expect(h.prompts).toHaveLength(0)
  })

  it('names the graphite character and profile accent for the dark theme', async () => {
    const h = await harness(undefined, [], { theme: 'dark', accent: 'teal' })
    const assembly = await h.ctx.systemPrompt.assemble()
    expect(h.host.appearance()).toEqual({ theme: 'dark', accent: 'teal' })
    const context = assembly.contexts.find(item => item.name === 'rich-inline:output-format')?.text
    expect(context).toContain('Active built-in appearance: graphite (calm gray surfaces')
    expect(context).toContain('accent #5cd4c0')
    // The live reminder carries the concrete palette and the color contract so a model cannot guess a light page.
    expect(context).toContain('--rich-bg #121317')
    expect(context).toContain('--rich-text #e3e5ea')
    expect(context).toContain('--rich-accent-ink #0b0f19')
    expect(context).toContain('Color contract')
    expect(context).toContain('Never write hex, rgb(), hsl() or named colors')
    expect(context).toContain('Do not set color, background or font-family on the outer wrapper')
  })

  it('states the color contract in the cached prompt and asks a disabled theme for an explicit color pair', async () => {
    const h = await harness(undefined, [], { theme: 'none', accent: 'violet' })
    const assembly = await h.ctx.systemPrompt.assemble()
    const section = assembly.sections.find(item => item.name === 'rich-inline:authoring')?.text
    expect(section).toContain('Color contract')
    expect(section).toContain('#1f2937')
    expect(section).not.toContain('You may make small local overrides')
    expect(assembly.contexts.find(item => item.name === 'rich-inline:output-format')?.text)
      .toContain('set an explicit readable text color and background together')
  })

  it('switches the theme live from profile settings without restarting or changing the cached system prompt', async () => {
    const h = await harness(undefined, [], {}, { live: true })
    const host = h.host
    const { mountId } = await h.bind(await h.publish())
    const before = await h.ctx.systemPrompt.assemble()
    const section = before.sections.find(item => item.name === 'rich-inline:authoring')?.text
    await h.live!.update({ theme: 'aurora' })
    expect(host.appearance()).toEqual({ theme: 'aurora', accent: 'blue' })
    // A restarted Host would have dropped this in-memory mount.
    expect((await host.snapshot({ sessionId: h.session.id, mountId })).scope.renderRevision).toBe(1)
    const after = await h.ctx.systemPrompt.assemble()
    expect(after.sections.find(item => item.name === 'rich-inline:authoring')?.text).toBe(section)
    expect(after.contexts.find(item => item.name === 'rich-inline:output-format')?.text).toContain('Active built-in appearance: aurora (polar night')
  })

  it('hides the generated settings page because the Client contributes its own theme row', async () => {
    const h = await harness()
    const release = vi.fn()
    const configure = vi.fn((_policy: { auto?: boolean }, _owner: unknown) => release)
    h.ctx.provide('settings', { configure } as never)
    await vi.waitFor(() => { expect(configure).toHaveBeenCalledOnce() })
    expect(configure.mock.calls[0]?.[0]).toEqual({ auto: false })
    // Identity only: printing a Fiber walks Context proxies.
    expect(Object.is(configure.mock.calls[0]?.[1], h.owner)).toBe(true)
    await h.owner.dispose()
    expect(release).toHaveBeenCalledOnce()
  })

  it('deduplicates bounded render repairs without business completion, authority, or replay on reopening', async () => {
    const h = await harness()
    const id = await h.publish(undefined, { confirmed: 'keep' })
    const first = await h.bind(id)
    await h.host.saveDraft({ sessionId: first.snapshot.scope.sessionId, mountId: first.mountId, draft: { baseRevision: 0, stateSchemaVersion: 1, fields: { last: 'unsent' }, dirty: ['last'] } })
    const report = { sessionId: first.snapshot.scope.sessionId, mountId: first.mountId, state: 'failed' as const, message: 'ReferenceError: undefinedChart' }
    expect(await h.host.reportRender(report)).toEqual({ code: 'RENDER_REPAIR_QUEUED', repairQueued: true })
    expect(await h.host.reportRender({ ...report, message: 'changed diagnostic' })).toEqual({ code: 'RENDER_ALREADY_REPORTED', repairQueued: false })
    await vi.waitFor(() => { expect(h.prompts).toHaveLength(1) })
    const feedback = h.prompts[0]!.content.find(part => part.type === 'text')
    expect(feedback?.type === 'text' && feedback.text.includes('untrusted-render-diagnostic')).toBe(true)
    expect((await h.host.snapshot({ sessionId: first.snapshot.scope.sessionId, mountId: first.mountId })).actions).toHaveLength(0)
    await expect(h.host.reportRender({ ...report, confirmed: true } as never)).rejects.toThrow('INVALID_RENDER_REPORT')
    const repaired = await h.tool('rich_inline_publish', { blockId: id, expectedRenderRevision: 1,
      html: '<div>Repaired</div>', css: '', js: '', fallbackText: 'Repaired', stateSchemaVersion: 1 })
    expect(repaired.isError).toBe(false)
    const stale = await h.tool('rich_inline_publish', { blockId: id, expectedRenderRevision: 1,
      html: '<div>Stale</div>', css: '', js: '', fallbackText: 'Stale', stateSchemaVersion: 1 })
    expect(stale.isError).toBe(true)
    await h.host.applyUpdate({ sessionId: first.snapshot.scope.sessionId, mountId: first.mountId, discardDraft: false })
    await expect(h.host.reportRender(report)).rejects.toThrow('STALE_MOUNT')
    const second = await h.host.mount({ sessionId: h.session.id, messageId: first.snapshot.scope.messageId, blockId: id })
    expect(second.snapshot.values).toEqual({ confirmed: 'keep' })
    expect(second.snapshot.draft.fields).toEqual({ last: 'unsent' })
    await h.host.reportRender({ sessionId: second.snapshot.scope.sessionId, mountId: second.mountId, state: 'rendered', message: '' })
    expect(await h.host.reportRender({ sessionId: second.snapshot.scope.sessionId, mountId: second.mountId, state: 'failed', message: 'Later error' })).toMatchObject({ repairQueued: true })
    await vi.waitFor(() => { expect(h.prompts).toHaveLength(2) })
    await h.publish(id)
    await h.host.applyUpdate({ sessionId: second.snapshot.scope.sessionId, mountId: second.mountId, discardDraft: false })
    const third = await h.host.mount({ sessionId: h.session.id, messageId: first.snapshot.scope.messageId, blockId: id })
    await h.host.reportRender({ sessionId: third.snapshot.scope.sessionId, mountId: third.mountId, state: 'rendered', message: '' })
    expect(await h.host.reportRender({ sessionId: third.snapshot.scope.sessionId, mountId: third.mountId, state: 'failed', message: 'Again' })).toEqual({ code: 'RENDER_REPAIR_LIMIT', repairQueued: false })
    const seed = h.session.snapshotEvents()
    await h.owner.dispose()
    await h.ctx.fiber.dispose()
    const reopened = await harness(h.dir, seed)
    const restored = await reopened.host.mount({ sessionId: reopened.session.id, messageId: first.snapshot.scope.messageId, blockId: id })
    expect(await reopened.host.reportRender({ sessionId: restored.snapshot.scope.sessionId, mountId: restored.mountId, state: 'failed', message: 'Again' })).toMatchObject({ repairQueued: false })
    expect(reopened.prompts).toHaveLength(0)
  })
  it('caps deployment budgets at 2 MiB content and 128 KiB input without changing defaults', () => {
    expect(RichInline.Config(limits)).toMatchObject({ maxContentBytes: RICH_MAX_CONTENT_BYTES, maxInputBytes: RICH_MAX_INPUT_BYTES })
    expect(() => RichInline.Config({ ...limits, maxContentBytes: RICH_MAX_CONTENT_BYTES + 1 })).toThrow()
    expect(() => RichInline.Config({ ...limits, maxInputBytes: RICH_MAX_INPUT_BYTES + 1 })).toThrow()
    expect(RichInline.Config({ ...limits, maxContentBytes: 1_024, maxInputBytes: 512 }))
      .toMatchObject({ maxContentBytes: 1_024, maxInputBytes: 512 })
  })
  it('publishes exactly 2 MiB JSON UTF-8 and rejects one additional byte before touching the old ledger', async () => {
    const h = await harness()
    const first = await h.publish()
    const request = publicationAtBytes(RICH_MAX_CONTENT_BYTES, first)
    expect(Buffer.byteLength(JSON.stringify(request))).toBe(RICH_MAX_CONTENT_BYTES)
    expect(JSON.stringify(request).length).toBeLessThan(RICH_MAX_CONTENT_BYTES)
    expect((await h.tool('rich_inline_publish', request)).isError).toBe(false)
    const m = await h.bind(first)
    const before = await readFile(join(h.dir, 'rich_inline.json'))
    const over = { ...request, html: request.html + 'a' }
    expect(Buffer.byteLength(JSON.stringify(over))).toBe(RICH_MAX_CONTENT_BYTES + 1)
    const rejected = await h.tool('rich_inline_publish', over)
    expect(rejected.isError).toBe(true)
    expect(rejected.content.some(part => part.type === 'text' && part.text.includes('BLOCK_PUBLICATION_TOO_LARGE'))).toBe(true)
    expect(await readFile(join(h.dir, 'rich_inline.json'))).toEqual(before)
    expect((await h.host.snapshot({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId })).manifest.html).toBe(request.html)
  }, 15_000)
  it('stores and reopens HTML above the 128 KiB input budget byte-identically via a genuine tool marker', async () => {
    const h = await harness()
    const request = publicationAtBytes(400_000)
    expect(Buffer.byteLength(request.html)).toBeGreaterThan(RICH_MAX_INPUT_BYTES)
    const published = await h.tool('rich_inline_publish', request)
    expect(published.isError).toBe(false)
    const text = published.content.find(part => part.type === 'text')
    if (text?.type !== 'text') throw new Error('missing publication marker')
    const blockId = richMarkerIds(text.text)[0]
    if (blockId === undefined) throw new Error('missing block identity')
    const m = await h.bind(blockId)
    expect(Buffer.from(m.snapshot.manifest.html)).toEqual(Buffer.from(request.html))
    const seed = h.session.snapshotEvents()
    await h.owner.dispose()
    await h.ctx.fiber.dispose()
    const reopened = await harness(h.dir, seed)
    const restored = await reopened.host.mount({ sessionId: reopened.session.id, messageId: m.snapshot.scope.messageId, blockId })
    expect(Buffer.from(restored.snapshot.manifest.html)).toEqual(Buffer.from(request.html))
    expect(restored.snapshot.manifest.contentHash).toBe(m.snapshot.manifest.contentHash)
  })
  it('admits exact 128 KiB JSON UTF-8 input and refuses its one-byte-over variant without creating an action', async () => {
    const h = await harness()
    const m = await h.bind(await h.publish())
    const base = { ...intent(m), values: { payload: '' } }
    const padding = RICH_MAX_INPUT_BYTES - Buffer.byteLength(JSON.stringify(base))
    const request = { ...base, values: { payload: '界'.repeat(Math.floor(padding / 3)) + 'a'.repeat(padding % 3) } }
    const before = await readFile(join(h.dir, 'rich_inline.json'))
    expect(Buffer.byteLength(JSON.stringify(request))).toBe(RICH_MAX_INPUT_BYTES)
    const over = { ...request, values: { payload: request.values.payload + 'a' } }
    expect(Buffer.byteLength(JSON.stringify(over))).toBe(RICH_MAX_INPUT_BYTES + 1)
    await expect(h.host.invoke(over)).rejects.toThrow('INVALID_ACTION')
    expect(await readFile(join(h.dir, 'rich_inline.json'))).toEqual(before)
    expect((await h.host.snapshot({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId })).actions).toEqual([])
    expect(await h.host.invoke(request)).toMatchObject({ accepted: true, state: 'accepted' })
    await vi.waitFor(() =>{  expect(h.prompts).toHaveLength(1) })
    const input = h.prompts[0]!.content.find(part => part.type === 'text')
    expect(input?.text).toContain('use rich_inline_update for data or rich_inline_publish for code changes')
  })
  it('commits last-keystroke draft, immutable receipt, and outbox together before returning accepted', async () => {
    const h = await harness()
    const m = await h.bind(await h.publish())
    const request = intent(m)
    const first = await h.host.invoke(request)
    const disk = JSON.parse(await readFile(join(h.dir, 'rich_inline.json'), 'utf8')) as { tables: { sessions: Record<string, RichSessionRecord> } }
    const aggregate = disk.tables.sessions[h.session.id]
    expect(aggregate!.blocks[m.snapshot.scope.blockId]!.draft.fields).toEqual({ text: 'last-key' })
    expect(aggregate!.actions[request.actionId]!.receipt).toEqual(first)
    expect(first).toMatchObject({ accepted: true, state: 'accepted' })
    expect(await h.host.invoke(request)).toEqual(first)
    await vi.waitFor(() =>{  expect(h.prompts).toHaveLength(1) })
    expect(h.flush).toHaveBeenCalled()
    expect((await h.host.snapshot({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId })).actions[0]?.terminal).toBe(false)
  })
  it('returns original receipt after draft and data advance; changed retry payload conflicts', async () => {
    const h = await harness()
    const m = await h.bind(await h.publish())
    const request = intent(m)
    const first = await h.host.invoke(request)
    await h.claim()
    await vi.waitFor(async () => {
      expect((await h.host.status({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId, actionId: request.actionId })).state).toBe('running')
    })
    await h.tool('rich_inline_complete', { actionId: request.actionId, state: 'completed', values: { result: 'done' } })
    await vi.waitFor(async () => {
      expect((await h.host.status({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId, actionId: request.actionId })).state).toBe('completed')
    })
    expect(await h.host.invoke(request)).toEqual(first)
    expect(await h.host.invoke({ ...request, values: { text: 'different' } })).toMatchObject({ accepted: false, code: 'ACTION_ID_CONFLICT' })
    expect((await h.host.snapshot({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId })).values).toEqual({ result: 'done' })
  })
  it('preserves dirty draft and defers full replacement until the host explicitly applies it', async () => {
    const h = await harness()
    const id = await h.publish()
    const m = await h.bind(id)
    expect(await h.host.saveDraft({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId, draft: { baseRevision: 0, stateSchemaVersion: 1, fields: { text: 'editing' }, dirty: ['text'] } })).toMatchObject({ accepted: true })
    expect(await h.host.saveDraft({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId, draft: { baseRevision: 0, stateSchemaVersion: 1, fields: { text: 'another-tab' }, dirty: ['text'] } })).toMatchObject({ code: 'DRAFT_CONFLICT' })
    await h.publish(id, { server: 'new-data' }, 2)
    const waiting = await h.host.snapshot({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId })
    expect(waiting.manifest.renderRevision).toBe(1)
    expect(waiting.pendingManifest?.renderRevision).toBe(2)
    expect(waiting.draft.fields).toEqual({ text: 'editing' })
    await expect(h.host.applyUpdate({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId, discardDraft: false })).rejects.toThrow('DIRTY_DRAFT')
    const applied = await h.host.applyUpdate({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId, discardDraft: true })
    expect(applied.archivedDrafts[0]?.fields).toEqual({ text: 'editing' })
    expect(applied.draft.fields).toEqual({})
    expect(() => h.host.snapshot({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId })).toThrow('STALE_MOUNT')
    expect(applied.manifest.renderRevision).toBe(2)
  })
  it('stages mounted replacements before a debounced draft arrives and keeps compatible edits on application', async () => {
    const h = await harness()
    const id = await h.publish()
    const m = await h.bind(id)
    await h.publish(id, { server: 'updated' })
    expect((await h.host.snapshot({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId })).pendingManifest?.renderRevision).toBe(2)
    await h.host.saveDraft({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId, draft: { baseRevision: 0, stateSchemaVersion: 1, fields: { text: 'last keystroke' }, dirty: ['text'] } })
    const applied = await h.host.applyUpdate({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId, discardDraft: false })
    expect(applied.draft).toMatchObject({ fields: { text: 'last keystroke' }, dirty: ['text'] })
    expect(applied.manifest.renderRevision).toBe(2)
    expect(() => h.host.snapshot({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId })).toThrow('STALE_MOUNT')
  })
  it('keeps a late old-render/data result on its action without overwriting the newer block', async () => {
    const h = await harness()
    const id = await h.publish()
    const m = await h.bind(id)
    const request = intent(m)
    await h.host.invoke(request)
    await h.claim()
    await h.host.snapshot({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId })
    await h.publish(id, { fresh: 'authoritative' })
    const next = await h.host.mount({ sessionId: h.session.id, messageId: m.snapshot.scope.messageId, blockId: id })
    expect(await h.host.invoke({ ...request, mountId: next.mountId })).toMatchObject({ accepted: true, state: 'accepted' })
    await h.tool('rich_inline_complete', { actionId: request.actionId, state: 'completed', values: { stale: 'late-result' } })
    await vi.waitFor(async () => {
      expect((await h.host.status({
        sessionId: next.snapshot.scope.sessionId, mountId: next.mountId, actionId: request.actionId,
      })).terminal).toBe(true)
    })
    expect((await h.host.snapshot({ sessionId: next.snapshot.scope.sessionId, mountId: next.mountId })).values).toEqual({ fresh: 'authoritative' })
    expect((await h.host.status({ sessionId: next.snapshot.scope.sessionId, mountId: next.mountId, actionId: request.actionId })).values).toEqual({ stale: 'late-result' })
  })
  it('keeps newer data and dirty input when a result arrives before a pending render is applied', async () => {
    const h = await harness()
    const id = await h.publish()
    const m = await h.bind(id)
    const request = intent(m)
    await h.host.invoke(request)
    await h.claim()
    const current = await h.host.snapshot({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId })
    await h.host.saveDraft({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId, draft: { baseRevision: current.draft.draftRevision, stateSchemaVersion: 1, fields: { text: 'new edit' }, dirty: ['text'] } })
    await h.publish(id, { newer: 'data' })
    await h.tool('rich_inline_complete', { actionId: request.actionId, state: 'completed', values: { old: 'result' } })
    await vi.waitFor(async () => {
      expect((await h.host.status({
        sessionId: m.snapshot.scope.sessionId, mountId: m.mountId, actionId: request.actionId,
      })).terminal).toBe(true)
    })
    const next = await h.host.snapshot({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId })
    expect(next.manifest.renderRevision).toBe(1)
    expect(next.pendingManifest?.renderRevision).toBe(2)
    expect(next.values).toEqual({ newer: 'data' })
    expect(next.draft.fields).toEqual({ text: 'new edit' })
  })
  it('records progress only from a successful exact-session tool result and rejects terminal progress', async () => {
    const h = await harness()
    const m = await h.bind(await h.publish())
    const request = intent(m)
    await h.host.invoke(request)
    await h.claim()
    await h.host.snapshot({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId })
    expect((await h.tool('rich_inline_progress', { actionId: request.actionId, done: 2, total: 3, label: 'two complete' })).isError).toBe(false)
    await vi.waitFor(async () => {
      expect((await h.host.status({
        sessionId: m.snapshot.scope.sessionId, mountId: m.mountId, actionId: request.actionId,
      })).progress?.done).toBe(2)
    })
    expect((await h.tool('rich_inline_progress', { actionId: request.actionId, done: 4, total: 3, label: 'invalid' })).isError).toBe(true)
    await h.tool('rich_inline_complete', { actionId: request.actionId, state: 'completed' })
    await vi.waitFor(async () => {
      expect((await h.host.status({
        sessionId: m.snapshot.scope.sessionId, mountId: m.mountId, actionId: request.actionId,
      })).terminal).toBe(true)
    })
    expect((await h.tool('rich_inline_progress', { actionId: request.actionId, done: 3, total: 3, label: 'late' })).isError).toBe(true)
    expect((await h.tool('rich_inline_progress', { actionId: 'foreign-action', done: 1, total: 1, label: 'foreign' })).isError).toBe(true)
  })
  it('observes PTC progress and completion without mounting a PTC executor', async () => {
    const h = await harness()
    const m = await h.bind(await h.publish())
    const request = intent(m)
    await h.host.invoke(request)
    await h.claim()
    const status = () => h.host.status({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId, actionId: request.actionId })
    expect((await h.tool('rich_inline_progress', { actionId: request.actionId, done: 1, total: 2, label: 'working' }, true, true)).isError).toBe(false)
    await vi.waitFor(async () => { expect((await status()).progress).toEqual({ done: 1, total: 2, label: 'working' }) })
    expect((await h.tool('rich_inline_complete', { actionId: request.actionId, state: 'completed', values: { result: 'done' } }, true, true)).isError).toBe(false)
    await vi.waitFor(async () => { expect(await status()).toMatchObject({ state: 'completed', terminal: true, values: { result: 'done' } }) })
  })
  it('cancels its queued prompt independently of BUSY without cancelling the whole Agent', async () => {
    const h = await harness()
    const m = await h.bind(await h.publish())
    const request = intent(m)
    await h.host.invoke(request)
    await vi.waitFor(() =>{  expect(h.prompts).toHaveLength(1) })
    const cancellation = await h.host.invoke({ ...request, actionId: brandString<RichActionId>(`cancel-${randomUUID()}`), actionName: 'cancel', targetActionId: request.actionId, values: {}, draft: request.draft })
    expect(cancellation.accepted).toBe(true)
    await vi.waitFor(async () => {
      expect((await h.host.status({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId, actionId: request.actionId })).state).toBe('cancelled')
    })
    expect(h.prompts).toHaveLength(1)
  })
  it('keeps the claim turn captured before a later turn starts', async () => {
    const h = await harness()
    const m = await h.bind(await h.publish())
    const request = intent(m)
    await h.host.invoke(request)
    await vi.waitFor(() => { expect(h.agent.inbox.nextTurn).toHaveLength(1) })
    const message = h.agent.inbox.nextTurn[0]!
    h.session.append('turn/start', { turn: 0 })
    h.session.append('user/message', message, { surfaceOp: 'append' })
    h.session.append('turn/end', { turn: 0, reason: { kind: 'completed' } })
    h.session.append('turn/start', { turn: 1 })
    await vi.waitFor(async () => {
      expect((await h.host.status({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId, actionId: request.actionId })).state).toBe('outcome_unknown')
    })
  })
  it('uses the prepared latest turn without copying unrelated history', async () => {
    const h = await harness()
    const m = await h.bind(await h.publish())
    const request = intent(m)
    await h.host.invoke(request)
    await vi.waitFor(() => { expect(h.agent.inbox.nextTurn).toHaveLength(1) })
    for (let turn = 0; turn < 100; turn++) {
      h.session.append('step/start', { turn, step: 1 })
    }
    h.session.append('turn/start', { turn: 100 })
    const snapshot = vi.spyOn(h.session, 'snapshotEvents')
    h.session.append('user/message', h.agent.inbox.nextTurn[0]!, { surfaceOp: 'append' })
    expect(snapshot).not.toHaveBeenCalled()
    await vi.waitFor(async () => {
      expect((await h.host.status({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId, actionId: request.actionId })).state).toBe('running')
    })
  })
  it('observes events through the compatibility path while hot recovery waits', async () => {
    const started = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const selected = Promise.withResolvers<{ ctx: Context; session: Session }>()
    const mounting = harness(undefined, [], {}, {
      beforeRichMount(ctx, session) {
        selected.resolve({ ctx, session })
        const read = session.readHistoryPages.bind(session)
        vi.spyOn(session, 'readHistoryPages').mockImplementation((options) => {
          const pages = read(options)
          return { async *[Symbol.asyncIterator]() {
            started.resolve(undefined)
            await release.promise
            yield* pages
          } }
        })
      },
    })
    try {
      const { session } = await selected.promise
      await started.promise
      const snapshot = vi.spyOn(session, 'snapshotEvents')
      session.append('turn/start', { turn: 7 })
      session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'during recovery' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
      expect(snapshot).toHaveBeenCalled()
      release.resolve(undefined)
      await mounting
      snapshot.mockClear()
      session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'after recovery' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
      expect(snapshot).not.toHaveBeenCalled()
    } finally {
      release.resolve(undefined)
      await mounting.catch(() => {})
    }
  })
  it('captures the correct turn when its event listener precedes projection drive', async () => {
    const h = await harness()
    const m = await h.bind(await h.publish())
    const request = intent(m)
    await h.host.invoke(request)
    await vi.waitFor(() => { expect(h.agent.inbox.nextTurn).toHaveLength(1) })
    h.session.append('turn/start', { turn: 8 })
    const snapshot = vi.spyOn(h.session, 'snapshotEvents')
    const dispatch = h.ctx.events.dispatch.bind(h.ctx.events)
    const reverse = vi.spyOn(h.ctx.events, 'dispatch').mockImplementation((mode, args) => {
      const isSessionEvent = mode === 'emit' && args[1] === 'session/event'
      const callbacks = dispatch(mode, args)
      return isSessionEvent ? callbacks.toReversed() : callbacks
    })
    try {
      h.session.append('user/message', h.agent.inbox.nextTurn[0]!, { surfaceOp: 'append' })
      expect(snapshot).not.toHaveBeenCalled()
    } finally {
      reverse.mockRestore()
    }
    await vi.waitFor(async () => {
      expect((await h.host.status({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId, actionId: request.actionId })).state).toBe('running')
    })
    h.session.append('turn/end', { turn: 8, reason: { kind: 'completed' } })
    await vi.waitFor(async () => {
      expect((await h.host.status({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId, actionId: request.actionId })).state).toBe('outcome_unknown')
    })
  })
  it('keeps a restored non-JSON Session on the synchronous compatibility path', async () => {
    let restored: Session | undefined
    let detach: (() => void) | undefined
    const warnings: string[] = []
    const h = await harness(undefined, [], {}, {
      beforeRichMount(ctx, session) {
        vi.spyOn(ctx.logger, 'warn').mockImplementation((message) => { warnings.push(String(message)) })
        const id = SessionId('rich-incompatible-history')
        restored = ctx.sessions.prepare(id, {
          seed: [{ type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: Number.NaN } }],
          meta: { ...session.header, id }, inheritedEventCount: SessionLogOffset(0), eventState: 'detached',
        })
        detach = ctx.sessions.enter(restored)
        ctx.sessions.announce(restored)
      },
    })
    try {
      if (restored === undefined) throw new Error('missing restored Session')
      expect(warnings.some(message => message.includes('using synchronous compatibility reader'))).toBe(true)
      const snapshot = vi.spyOn(restored, 'snapshotEvents')
      restored.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      expect(snapshot).toHaveBeenCalled()
      const live = vi.spyOn(h.session, 'snapshotEvents')
      h.session.append('turn/start', { turn: 2 })
      live.mockClear()
      h.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
      expect(live).not.toHaveBeenCalled()
    } finally {
      detach?.()
    }
  })
  it('rejects activation when preparation fails for an unexpected reason', async () => {
    const failure = new Error('unexpected history failure')
    await expect(harness(undefined, [], {}, {
      beforeRichMount(_ctx, session) {
        vi.spyOn(session, 'readHistoryPages').mockImplementation(() => { throw failure })
      },
    })).rejects.toBe(failure)
  })
  it('drains a hot recovery when the plugin owner is disposed', async () => {
    const started = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const selected = Promise.withResolvers<Context>()
    const mounting = harness(undefined, [], {}, {
      beforeRichMount(ctx, session) {
        selected.resolve(ctx)
        const read = session.readHistoryPages.bind(session)
        vi.spyOn(session, 'readHistoryPages').mockImplementation((options) => {
          const pages = read(options)
          return { async *[Symbol.asyncIterator]() {
            started.resolve(undefined)
            await release.promise
            yield* pages
          } }
        })
      },
    })
    const outcome = mounting.then(() => 'mounted', () => 'disposed')
    const ctx = await selected.promise
    try {
      await started.promise
      const fiber = [...ctx.registry.get(RichInline)!.fibers][0]!
      const closing = fiber.dispose()
      expect(fiber.uid).toBeNull()
      release.resolve(undefined)
      await closing
      await outcome
      expect(ctx.get('richInline')).toBeUndefined()
    } finally {
      release.resolve(undefined)
      await ctx.fiber.dispose()
      await outcome
    }
  })
  it('does not process a claim when the latest turn start has malformed data', async () => {
    const h = await harness()
    const m = await h.bind(await h.publish())
    const request = intent(m)
    await h.host.invoke(request)
    await vi.waitFor(() => { expect(h.agent.inbox.nextTurn).toHaveLength(1) })
    const before = await h.host.status({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId, actionId: request.actionId })
    const warn = vi.spyOn(h.ctx.logger, 'warn')
    try {
      h.session.append('turn/start', null as never)
      h.session.append('user/message', h.agent.inbox.nextTurn[0]!, { surfaceOp: 'append' })
      expect(warn.mock.calls.some(args => String(args[0]).includes("reading 'turn'"))).toBe(true)
      expect(await h.host.status({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId, actionId: request.actionId }))
        .toMatchObject({ state: before.state })
    } finally {
      warn.mockRestore()
    }
  })
  it('processes a claim after a valid turn start follows a malformed one', async () => {
    const h = await harness()
    const m = await h.bind(await h.publish())
    const request = intent(m)
    await h.host.invoke(request)
    await vi.waitFor(() => { expect(h.agent.inbox.nextTurn).toHaveLength(1) })
    h.session.append('turn/start', null as never)
    h.session.append('turn/start', { turn: 3 })
    h.session.append('user/message', h.agent.inbox.nextTurn[0]!, { surfaceOp: 'append' })
    await vi.waitFor(async () => {
      expect((await h.host.status({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId, actionId: request.actionId })).state).toBe('running')
    })
  })
  it('does not treat a claim before the first turn as a claim in turn zero', async () => {
    const h = await harness()
    const m = await h.bind(await h.publish())
    const request = intent(m)
    await h.host.invoke(request)
    await vi.waitFor(() => { expect(h.agent.inbox.nextTurn).toHaveLength(1) })
    h.session.append('user/message', h.agent.inbox.nextTurn[0]!, { surfaceOp: 'append' })
    await vi.waitFor(async () => {
      expect((await h.host.status({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId, actionId: request.actionId })).state).toBe('running')
    })
    const previousFlushes = h.flush.mock.calls.length
    h.session.append('turn/end', { turn: 0, reason: { kind: 'completed' } })
    await vi.waitFor(() => { expect(h.flush.mock.calls.length).toBeGreaterThan(previousFlushes) })
    expect((await h.host.status({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId, actionId: request.actionId })).state).toBe('running')
  })
  it('records a running cancellation and its late terminal result without changing authority', async () => {
    const h = await harness()
    const m = await h.bind(await h.publish(undefined, { original: 'data' }))
    const request = intent(m)
    await h.host.invoke(request)
    await h.claim()
    await h.host.snapshot({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId })
    await h.host.invoke({ ...request, actionId: brandString<RichActionId>(`cancel-${randomUUID()}`), actionName: 'cancel', targetActionId: request.actionId, values: {} })
    await vi.waitFor(async () => {
      expect((await h.host.status({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId, actionId: request.actionId })).state).toBe('cancel_requested')
    })
    await h.tool('rich_inline_complete', { actionId: request.actionId, state: 'completed', values: { late: 'cannot undo work' } })
    await vi.waitFor(async () => {
      expect((await h.host.status({
        sessionId: m.snapshot.scope.sessionId, mountId: m.mountId, actionId: request.actionId,
      })).terminal).toBe(true)
    })
    expect(await h.host.status({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId, actionId: request.actionId })).toMatchObject({ state: 'completed', lateAfterCancel: true })
    expect((await h.host.snapshot({ sessionId: m.snapshot.scope.sessionId, mountId: m.mountId })).values).toEqual({ original: 'data' })
  })
  it('retries its durable outbox with the original RPC identity and bounds permanent failures', async () => {
    const h = await harness()
    const m = await h.bind(await h.publish())
    const request = intent(m)
    h.prompt.mockRejectedValueOnce(new Error('temporary transport failure')).mockRejectedValueOnce(new Error('temporary transport failure'))
    await h.host.invoke(request)
    await vi.waitFor(() =>{  expect(h.prompts).toHaveLength(1) })
    expect(h.prompt).toHaveBeenCalledTimes(3)
    expect(new Set(h.prompt.mock.calls.map(([value]) => value.requestId)).size).toBe(1)
    const other = await h.bind(await h.publish())
    const failed = intent(other)
    h.prompt.mockRejectedValue(new Error('permanent transport failure'))
    await h.host.invoke(failed)
    await vi.waitFor(async () => {
      expect((await h.host.status({ sessionId: other.snapshot.scope.sessionId, mountId: other.mountId, actionId: failed.actionId })).state).toBe('outcome_unknown')
    })
    expect(h.prompt).toHaveBeenCalledTimes(6)
    const disk = JSON.parse(await readFile(join(h.dir, 'rich_inline.json'), 'utf8')) as { tables: { sessions: Record<string, RichSessionRecord> } }
    expect(disk.tables.sessions[h.session.id]!.actions[failed.actionId]).toMatchObject({ outbox: false, dispatchAttempts: 3 })
  })
  it('reopens actual ledger bytes with preserved inputs and proactively restores pending work', async () => {
    const h = await harness()
    const m = await h.bind(await h.publish())
    const request = intent(m)
    await h.host.invoke(request)
    await vi.waitFor(() =>{  expect(h.prompts).toHaveLength(1) })
    const seed = h.session.snapshotEvents()
    await h.owner.dispose()
    await h.ctx.fiber.dispose()
    const reopened = await harness(h.dir, seed)
    const restored = await reopened.host.mount({ sessionId: reopened.session.id,
      messageId: m.snapshot.scope.messageId, blockId: m.snapshot.scope.blockId })
    expect(restored.mountId).not.toBe(m.mountId)
    expect(restored.snapshot.draft.fields).toEqual({ text: 'last-key' })
    expect(restored.snapshot.actions[0]?.actionId).toBe(request.actionId)
    expect(reopened.resolved).toHaveBeenCalled()
    expect(reopened.prompts).toHaveLength(0)
  })
  it.each(['settled', 'pending'] as const)('mounts a healthy Session beside corrupt history with %s actions', async (phase) => {
    const h = await harness()
    const mounted = await h.bind(await h.publish())
    const request = intent(mounted)
    await h.host.invoke(request)
    if (phase === 'settled') {
      await h.claim()
      await h.tool('rich_inline_complete', { actionId: request.actionId, state: 'completed' })
      await vi.waitFor(async () => {
        const status = await h.host.status({ sessionId: request.sessionId, mountId: request.mountId, actionId: request.actionId })
        expect(status.terminal).toBe(true)
      })
    }
    const events = h.session.snapshotEvents()
    await h.ctx.fiber.dispose()
    const ledgerPath = join(h.dir, 'rich_inline.json')
    const source = JSON.parse(await readFile(ledgerPath, 'utf8')) as { tables: { sessions: Record<string, RichSessionRecord> } }
    const historyError = new SessionQueryError('Invalid stored turn', 'SESSION_QUERY_CORRUPT_SESSION')
    let historyReadable = false
    const reopened = await harness(h.dir, [], {}, {
      sessionId: SessionId('session-rich-healthy'),
      beforeRichMount(ctx) {
        const query = ctx.sessionQuery.observeSession.bind(ctx.sessionQuery)
        const observation: SessionObservation = {
          source: 'prepared', header: h.session.header, events, cursor: events.at(-1)?.seq ?? -1,
          inheritedEventCount: h.session.inheritedEventCount, retain: () => observation, [Symbol.dispose]() {},
        }
        vi.spyOn(ctx.sessionQuery, 'observeSession').mockImplementation((sessionId, options) => {
          if (sessionId !== h.session.id) return query(sessionId, options)
          if (!historyReadable) return Promise.reject(historyError)
          return Promise.resolve(observation)
        })
      },
    })
    const healthy = await reopened.bind(await reopened.publish())
    expect(healthy.snapshot.manifest.fallbackText).toBe('Arbitrary form fallback')
    expect(reopened.resolved).not.toHaveBeenCalledWith(h.session.id)
    expect(reopened.prompts).toEqual([])
    expect(reopened.ctx.sessionQuery.observeSession).toHaveBeenCalledTimes(phase === 'settled' ? 1 : 2)
    if (phase === 'pending') {
      historyReadable = true
      await expect(reopened.host.mount(mounted.snapshot.scope)).rejects.toBe(historyError)
    }
    const stored = JSON.parse(await readFile(ledgerPath, 'utf8')) as typeof source
    expect(stored.tables.sessions[h.session.id]).toEqual(source.tables.sessions[h.session.id])
  })
  it('refuses malformed authoritative storage instead of treating its actions as absent', async () => {
    const h = await harness()
    await h.bind(await h.publish())
    await h.owner.dispose()
    await h.ctx.fiber.dispose()
    await writeFile(join(h.dir, 'rich_inline.json'), '{bad-json', 'utf8')
    const ctx = new Context()
    resources.push({ ctx, root: h.dir, remove: false })
    await ctx.plugin(Storage)
    await ctx.plugin(StorageJson, { root: h.dir })
    await ctx.plugin(StorageDomain, { backend: 'json' })
    const { richLedgerSpec } = await import('../src/host/ledger.ts')
    await expect(ctx.storage.domain.open(richLedgerSpec)).rejects.toThrow('valid JSON')
  })
})
