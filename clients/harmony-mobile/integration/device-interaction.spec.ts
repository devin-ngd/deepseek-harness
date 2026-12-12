/** Phone authorization and input checks with synthetic Gateway requests and credentials. */
import { expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { RemoteEventParticipantPolicy } from '@deepseek-ai/dsh-api-gateway'
import { MemoryCredentials } from '../../../packages/credentials/authorization/tests/memory.ts'
import { DeviceInteractionAccess } from '../desktop-plugin/src/device-interaction.ts'
import { DeviceInteractionConsent } from '../desktop-plugin/src/device-interaction-consent.ts'
import { deviceInteractionRequestSchema, type DeviceInteractionDecision } from '../src/device-interaction-protocol.ts'

const requestId = '5d6cb928-8259-4c1c-9529-f89a2ac888b3'
const sessionId = 'phone-interaction-test'
const agent = { session: { id: sessionId, header: {} } }
type Frame = Parameters<RemoteEventParticipantPolicy['admits']>[0]

function world() {
  const ctx = new Context()
  let open: Frame | undefined
  let decision: unknown
  const agents = { get: (id: string) => id === sessionId ? agent : undefined }
  const gateway = { registerRemoteEventParticipant(policy: RemoteEventParticipantPolicy) {
    return {
      pending: () => open !== undefined && policy.admits(open, agent) ? [open] : [],
      answer: (id: string, value: unknown) => {
        if (open === undefined || open.eventId !== id || !policy.admits(open, agent) || !policy.accepts(open, value)) return false
        decision = value
        open = undefined
        return true
      },
      dispose: () => {},
    }
  } }
  Object.defineProperties(ctx, { agents: { value: agents }, typertGateway: { value: gateway } })
  const access = new DeviceInteractionAccess(ctx)
  const set = (event: string, request: Frame['request']) => {
    open = { type: 'waterfall', event, eventId: requestId as Frame['eventId'], agentId: sessionId as Frame['agentId'], request }
  }
  return { access, set, decision: () => decision }
}

it('presents ordinary live questions only to the opted-in phone in the selected Session', () => {
  const { access, set } = world()
  const request = { method: 'interactions', sessionId } as const
  const questions = [{ id: 'q', question: 'Ship?', options: [{ label: 'Yes' }] }]
  set('user-questions/request', { questions })
  expect(access.request(request, () => true)).toEqual({ enabled: true, items: [] })
  set('user-questions/request', { toolCallId: 'question-call', questions })
  expect(access.request(request, () => false)).toEqual({ enabled: false, items: [] })
  expect(access.request({ ...request, sessionId: 'another-session' }, () => true)).toEqual({ enabled: true, items: [] })
  expect(access.request(request, () => true)).toEqual({ enabled: true, items: [{ kind: 'question', id: requestId, questions }] })
  set('user-questions/request', { toolCallId: 'plan-call', questions: [{ ...questions[0], intent: { kind: 'plan-review' } }] })
  expect(access.request(request, () => true)).toEqual({ enabled: true, items: [] })
})

it('checks the exact approval or question before accepting an answer and refuses replay', () => {
  const { access, set, decision } = world()
  const submit = (decision: DeviceInteractionDecision, active = true) => access.request({ method: 'interaction-decide', sessionId, decision }, () => active)
  set('user-questions/request', { toolCallId: 'ask-1', questions: [{ id: 'q', question: 'Ship?', options: [{ label: 'Yes' }] }] })
  expect(submit({ kind: 'approval', id: requestId, outcome: 'allowed-once' })).toEqual({ outcome: 'invalid' })
  expect(submit({ kind: 'question', id: requestId, answers: [{ id: 'q', selected: ['Unknown'] }] })).toEqual({ outcome: 'invalid' })
  const answer = { kind: 'question', id: requestId, answers: [{ id: 'q', selected: ['Yes'] }] } as const
  expect(submit({ ...answer, answers: [{ id: 'q', selected: ['Yes'] }] })).toEqual({ outcome: 'accepted' })
  expect(decision()).toEqual({ answers: [{ id: 'q', selected: ['Yes'] }] })
  expect(submit({ ...answer, answers: [{ id: 'q', selected: ['Yes'] }] })).toEqual({ outcome: 'stale' })
  set('approval/request', { toolName: 'ops_bash', reason: 'One command' })
  expect(submit({ kind: 'approval', id: requestId, outcome: 'allowed-once' })).toEqual({ outcome: 'stale' })
  set('approval/request', { callId: 'tool-call', toolName: 'ops_bash', reason: 'One command' })
  expect(submit({ kind: 'approval', id: requestId, outcome: 'allowed-once' })).toEqual({ outcome: 'denied' })
  expect(decision()).toEqual({ answers: [{ id: 'q', selected: ['Yes'] }] })
  expect(submit({ kind: 'approval', id: requestId, outcome: 'rejected' }, false)).toEqual({ outcome: 'denied' })
  expect(submit({ kind: 'approval', id: requestId, outcome: 'rejected' })).toEqual({ outcome: 'accepted' })
  expect(decision()).toBe('rejected')
  const args = JSON.stringify({ command: 'git status', description: '检查仓库' })
  set('approval/request', { callId: 'tool-call-2', toolName: 'ops_bash', argumentsJson: args })
  expect(access.request({ method: 'interactions', sessionId }, () => true)).toMatchObject({ items: [{ argumentsJson: args }] })
  expect(submit({ kind: 'approval', id: requestId, outcome: 'allowed-once' })).toEqual({ outcome: 'accepted' })
  expect(decision()).toBe('allowed-once')
  for (const argumentsJson of ['not-json', JSON.stringify({ command: '界'.repeat(11000) }), JSON.stringify({ command: 'x'.repeat(32768) })]) {
    set('approval/request', { callId: 'tool-call-3', toolName: 'ops_bash', argumentsJson })
    expect(access.request({ method: 'interactions', sessionId }, () => true)).toMatchObject({ items: [{ kind: 'approval', id: requestId }] })
    const view = access.request({ method: 'interactions', sessionId }, () => true)
    expect('items' in view && view.items[0]).not.toHaveProperty('argumentsJson')
    expect(submit({ kind: 'approval', id: requestId, outcome: 'allowed-once' })).toEqual({ outcome: 'denied' })
  }
  const exact = JSON.stringify({ command: 'x'.repeat(32754) })
  expect(Buffer.byteLength(exact, 'utf8')).toBe(32768)
  set('approval/request', { callId: 'tool-call-exact', toolName: 'ops_bash', argumentsJson: exact })
  expect(submit({ kind: 'approval', id: requestId, outcome: 'allowed-once' })).toEqual({ outcome: 'accepted' })
  expect(deviceInteractionRequestSchema.safeParse({ method: 'interaction-decide', sessionId, decision: { kind: 'approval', id: requestId, outcome: 'always' } }).success).toBe(false)
})

it('shows Chinese, English, then the original approval reason', () => {
  const { access, set } = world()
  for (const [displayReason, expected] of [[{ en: 'English', zh: '中文' }, '中文'], [{ en: 'English' }, 'English'], [undefined, 'original']] as const) {
    set('approval/request', { callId: 'call', toolName: 'tool', reason: 'original', ...(displayReason === undefined ? {} : { displayReason }) })
    expect(access.request({ method: 'interactions', sessionId }, () => true)).toMatchObject({ items: [{ reason: expected }] })
  }
})

it('validates every answer in a multi-question batch before resolving', () => {
  const { access, set, decision } = world()
  set('user-questions/request', { toolCallId: 'multi', questions: [
    { id: 'first', question: 'Choose one', options: [{ label: 'A' }, { label: 'B' }] },
    { id: 'second', question: 'Choose several', multiSelect: true, options: [{ label: 'X' }, { label: 'Y' }] },
  ] })
  const submit = (answers: Array<{ id: string; selected: string[]; custom?: string }>) => access.request({ method: 'interaction-decide', sessionId, decision: { kind: 'question', id: requestId, answers } }, () => true)
  expect(submit([{ id: 'first', selected: ['A'] }])).toEqual({ outcome: 'invalid' })
  expect(submit([{ id: 'first', selected: ['A'] }, { id: 'first', selected: ['B'] }])).toEqual({ outcome: 'invalid' })
  expect(submit([{ id: 'first', selected: ['A', 'B'] }, { id: 'second', selected: [] }])).toEqual({ outcome: 'invalid' })
  expect(submit([{ id: 'first', selected: ['A'], custom: 'other' }, { id: 'second', selected: [] }])).toEqual({ outcome: 'invalid' })
  expect(decision()).toBeUndefined()
  const answers = [{ id: 'first', selected: ['A'] }, { id: 'second', selected: ['X', 'Y'], custom: 'other' }]
  expect(submit(answers)).toEqual({ outcome: 'accepted' })
  expect(decision()).toEqual({ answers })
})

it('stores consent separately for the exact binding and invalidates old authorization on withdrawal', async () => {
  const ctx = new Context()
  await ctx.plugin(MemoryCredentials)
  ctx.provide('profileContext', { name: 'desktop', dir: '.', patchPath: 'patch.yml', cwd: '.', home: '.', installAnchor: '.', startedBundles: [], overlays: [], telemetryDisabledEnv: undefined })
  const consent = new DeviceInteractionConsent(ctx, 'desktop', 'phone')
  const { access, set } = world()
  set('approval/request', { callId: 'tool-call', toolName: 'tool' })
  const poll = async () => access.request({ method: 'interactions', sessionId }, await consent.authorize('first-signature'))
  expect((await consent.authorize('first-signature'))()).toBe(false)
  expect(await poll()).toEqual({ enabled: false, items: [] })
  await consent.write('first-signature')
  const approved = await consent.authorize('first-signature')
  const readFinished = Promise.withResolvers<void>()
  const releaseRead = Promise.withResolvers<void>()
  const originalRead = ctx.credentials.readRecord.bind(ctx.credentials)
  const delayedRead = vi.spyOn(ctx.credentials, 'readRecord').mockImplementationOnce(async key => {
    const oldRecord = await originalRead(key)
    readFinished.resolve()
    await releaseRead.promise
    return oldRecord
  })
  const racingAuthorization = consent.authorize('first-signature')
  await readFinished.promise
  await consent.write(undefined)
  releaseRead.resolve()
  const stale = await racingAuthorization
  expect(stale()).toBe(false)
  delayedRead.mockRestore()
  await consent.write('first-signature')
  const current = await consent.authorize('first-signature')
  expect(current()).toBe(true)
  expect(await poll()).toMatchObject({ enabled: true, items: [{ id: requestId }] })
  expect((await consent.authorize('other-signature'))()).toBe(false)
  const withdrawing = consent.write(undefined)
  expect(approved()).toBe(false)
  expect(current()).toBe(false)
  await withdrawing
  expect((await consent.authorize('first-signature'))()).toBe(false)
  expect(await poll()).toEqual({ enabled: false, items: [] })
})

it('inspects missing, matching, mismatched, malformed and withdrawn consent without exposing the record', async () => {
  const ctx = new Context()
  await ctx.plugin(MemoryCredentials)
  ctx.provide('profileContext', { name: 'desktop', dir: '.', patchPath: 'patch.yml', cwd: '.', home: '.', installAnchor: '.', startedBundles: [], overlays: [], telemetryDisabledEnv: undefined })
  const consent = new DeviceInteractionConsent(ctx, 'desktop', 'phone')
  const missing = { present: false, valid: false, matchesBinding: false, validity: 'none', reason: 'missing' }
  expect(await consent.inspect('first-signature')).toEqual(missing)
  await consent.write('first-signature')
  const granted = { present: true, valid: true, matchesBinding: true, validity: 'until-revoked', reason: 'granted' }
  expect(await consent.inspect('first-signature')).toEqual(granted)
  expect(await consent.inspect('other-signature')).toEqual({ ...granted, matchesBinding: false, reason: 'signature-mismatch' })
  expect(await consent.inspect()).toEqual({ ...granted, matchesBinding: false, reason: 'not-bound' })
  const [entry] = await ctx.credentials.listRecords()
  await ctx.credentials.modifyRecord(entry!.key, async () => ({ kind: 'grant', payload: { signature: 'first-signature' } }))
  expect(await consent.inspect('first-signature')).toEqual({ ...missing, present: true, reason: 'malformed' })
  expect(await ctx.credentials.readRecord(entry!.key)).toEqual({ kind: 'grant', payload: { signature: 'first-signature' } })
  await consent.write(undefined)
  expect(await consent.inspect('first-signature')).toEqual(missing)
})
