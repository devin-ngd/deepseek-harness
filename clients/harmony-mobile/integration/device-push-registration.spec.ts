/** Offline push token registration: credentials store contract, protocol bounds and the phone-side delivery gate. No device, network or real Push Kit is used. */
import { expect, it, vi } from 'vitest'
import { constants, generateKeyPairSync, verify } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { signHuaweiPushTarget } from '../desktop-plugin/src/huawei-push-jwt.ts'
import { DevicePushSender } from '../desktop-plugin/src/device-push-sender.ts'
import { Context } from '@deepseek-ai/cordis'
import { MemoryCredentials } from '../../../packages/credentials/authorization/tests/memory.ts'
import { desktopKey, phoneKey } from './phase39-fixture.ts'
import { p256CredentialId } from './p256-public.ts'
import { deviceBindingBytes, deviceBindingSchema, type DeviceBinding } from '../src/device-binding-protocol.ts'
import { parsePushRegister, pushRegisterReplySchema, pushTokenSchema } from '../src/device-push-protocol.ts'
import { describeSystemPush, sendSystemPush, validSystemPushTarget } from '../src/system-push-send.ts'
import { DevicePushRegistration } from '../desktop-plugin/src/device-push-registration.ts'
import { DeviceProductRpc } from '../src/device-product-rpc.ts'
import { NativeDeviceCore } from '../src/native-device-bridge.ts'
import type { ProductConnection } from '../src/paired-product-transport.ts'
import { deviceGrantOperations } from '../src/device-operations.ts'

const token = 'AQAA-default-push-token-0123456789abcdef'

async function desktop(desktopId = 'push-desktop', deviceId = 'push-phone') {
  const ctx = new Context()
  await ctx.plugin(MemoryCredentials)
  ctx.provide('profileContext', { name: 'desktop', dir: '.', patchPath: 'patch.yml', cwd: '.', home: '.', installAnchor: '.', startedBundles: [], overlays: [], telemetryDisabledEnv: undefined })
  return { ctx, credentials: ctx.credentials, store: new DevicePushRegistration(ctx, desktopId, deviceId) }
}

async function binding(overrides: Partial<DeviceBinding> = {}): Promise<DeviceBinding> {
  const body = { schema: 'harmony-device-binding/1' as const, bindingId: 'push-binding', desktopId: 'push-desktop', profileId: 'desktop' as const, deviceId: 'push-phone',
    identityAlias: 'push-original-phone', desktopPublicSpki: desktopKey.publicSpki, phonePublicSpki: phoneKey.publicSpki,
    desktopCredentialId: p256CredentialId(desktopKey.publicSpki), credentialId: p256CredentialId(phoneKey.publicSpki), audience: 'relay.example',
    scope: { kind: 'all-visible-sessions' as const, profileId: 'desktop' as const }, operations: [...deviceGrantOperations], epoch: 1, createdAt: 1, revoked: false, ...overrides }
  const signature = (await desktopKey.sign(deviceBindingBytes(body))).toString('base64url')
  return deviceBindingSchema.parse({ ...body, signature })
}

it('a token is stored under the authenticated binding and read back only by the same device identity', async () => {
  const { store, credentials } = await desktop()
  expect(await store.resolve(await binding())).toBeNull()
  await store.register(await binding(), token, 1000)
  expect(await store.registered(await binding())).toBe(true)
  expect(await store.resolve(await binding())).toBe(token)
  const listed = await credentials.listRecords()
  expect(listed).toHaveLength(1)
  expect(JSON.stringify(listed)).not.toContain(token)
  expect(String(listed[0]?.key)).toMatch(/\/push-[0-9a-f]{64}$/)
  const foreign = await binding({ deviceId: 'another-phone', credentialId: p256CredentialId(phoneKey.publicSpki) })
  await expect(store.resolve(foreign)).rejects.toThrow('device push binding denied')
  await expect(store.register(foreign, token, 1000)).rejects.toThrow('device push binding denied')
})

it('a rebound device with a new epoch or credential cannot read the token registered under the old binding', async () => {
  const { store } = await desktop()
  await store.register(await binding(), token, 1000)
  expect(await store.resolve(await binding({ epoch: 2 }))).toBeNull()
  expect(await store.resolve(await binding({ bindingId: 'push-binding-replaced', epoch: 2 }))).toBeNull()
  expect(await store.resolve(await binding({ phonePublicSpki: desktopKey.publicSpki, credentialId: p256CredentialId(desktopKey.publicSpki) }))).toBeNull()
  expect(await store.resolve(await binding())).toBe(token)
})

it('a revoked or foreign binding can neither register nor resolve, and revocation cleanup removes the stored token', async () => {
  const { store } = await desktop()
  const revoked = await binding({ revoked: true, epoch: 2 })
  await expect(store.register(revoked, token, 1000)).rejects.toThrow('device push binding denied')
  await store.register(await binding(), token, 1000)
  await expect(store.resolve(revoked)).rejects.toThrow('device push binding denied')
  await expect(store.register(await binding({ desktopId: 'other-desktop' }), token, 1000)).rejects.toThrow('device push binding denied')
  await store.clear()
  expect(await store.resolve(await binding())).toBeNull()
  await store.clear()
})

it('the registration body is bounded: unknown fields, blank tokens and whitespace are rejected before any store is touched', () => {
  expect(parsePushRegister({ token })).toBe(token)
  expect(() => parsePushRegister({ token, deviceId: 'spoof' })).toThrow()
  expect(() => parsePushRegister({ token: '' })).toThrow()
  expect(() => parsePushRegister({ token: 'has space' })).toThrow()
  expect(() => parsePushRegister({ token: 'x'.repeat(4097) })).toThrow()
  expect(pushTokenSchema.safeParse('a'.repeat(4096)).success).toBe(true)
  expect(pushRegisterReplySchema.safeParse({ outcome: 'registered', epoch: 1 }).success).toBe(true)
  expect(pushRegisterReplySchema.safeParse({ outcome: 'registered' }).success).toBe(false)
  expect(pushRegisterReplySchema.safeParse({ outcome: 'unavailable', token }).success).toBe(false)
})

it('the phone sends the token once as a bounded push-register packet over the paired carrier and returns only the desktop acknowledgement', async () => {
  const sent: Array<{ id: string; packet: string }> = []
  let rpc: DeviceProductRpc | undefined
  const bridge = Object.create(NativeDeviceCore.prototype, {
    policy: { value: { e2e: { maxPlaintextBytes: 8192 } } },
    active: { value: () => ({ send: async ({ id, value }: { id: string; value: object }) => {
      sent.push({ id, packet: JSON.stringify(value) })
      rpc?.receive(JSON.stringify({ kind: 'result', id, value: { outcome: 'registered', epoch: 1 } }))
    } }) },
  }) as NativeDeviceCore
  const network: ProductConnection = {
    request: (id, packet) => bridge.request(id, packet),
    follow: async () => {}, stop: async () => {}, close: async () => {},
  }
  rpc = new DeviceProductRpc(network, { after: () => () => {} }, 1000, 4, 'push-test')
  expect(await rpc.call({ method: 'push-register', token })).toEqual({ outcome: 'registered', epoch: 1 })
  expect(sent).toHaveLength(1)
  expect(JSON.parse(sent[0]!.packet)).toEqual({ method: 'push-register', token })
  expect(sent[0]!.id).toMatch(/^push-test-rpc-1$/)
  expect(JSON.stringify(sent)).not.toContain('deviceId')
  await expect(bridge.request('invalid-push', JSON.stringify({ method: 'push-register', token, deviceId: 'spoof' }))).rejects.toThrow()
  expect(sent).toHaveLength(1)
  rpc.close()
})

it('signs a fresh one-hour PS256 bearer using the local Huawei service account', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const account = {
    project_id: '1234', key_id: 'fixture-key', sub_account: '5678',
    private_key: privateKey.export({ format: 'pem', type: 'pkcs8' }),
    token_uri: 'https://oauth-login.cloud.huawei.com/oauth2/v3/token',
  }
  const now = 1795800000000
  const first = signHuaweiPushTarget(account, now)
  const next = signHuaweiPushTarget(account, now + 3600000)
  expect(first.projectId).toBe(account.project_id)
  for (const [target, issued] of [[first, now / 1000], [next, now / 1000 + 3600]] as const) {
    const [header, claims, signature] = target.bearer.split('.')
    expect(JSON.parse(Buffer.from(header!, 'base64url').toString())).toEqual({ kid: account.key_id, typ: 'JWT', alg: 'PS256' })
    expect(JSON.parse(Buffer.from(claims!, 'base64url').toString())).toEqual({ aud: account.token_uri, iss: account.sub_account, iat: issued, exp: issued + 3600 })
    expect(verify('sha256', Buffer.from(`${header}.${claims}`), { key: publicKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }, Buffer.from(signature!, 'base64url'))).toBe(true)
  }
  const dir = await mkdtemp(join(tmpdir(), 'dsh-push-account-'))
  try {
    const { ctx, credentials } = await desktop()
    const sender = new DevicePushSender(ctx, 'push-desktop', 'push-phone')
    const file = join(dir, 'account.json')
    await writeFile(file, JSON.stringify(account))
    await sender.configure({ serviceAccountFile: file }, now)
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      const initial = await sender.resolve()
      clock.mockReturnValue(now + 3600000)
      const refreshed = await sender.resolve()
      expect(initial?.projectId).toBe(account.project_id)
      expect(refreshed?.projectId).toBe(account.project_id)
      expect(refreshed?.bearer).not.toBe(initial?.bearer)
      for (const [target, issued] of [[initial, now / 1000], [refreshed, now / 1000 + 3600]] as const) {
        expect(target).not.toBeNull()
        const [header, claims, signature] = target!.bearer.split('.')
        expect(JSON.parse(Buffer.from(claims!, 'base64url').toString())).toMatchObject({ iat: issued, exp: issued + 3600 })
        expect(verify('sha256', Buffer.from(`${header}.${claims}`), { key: publicKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }, Buffer.from(signature!, 'base64url'))).toBe(true)
      }
    } finally { clock.mockRestore() }
    const items = await credentials.listRecords()
    const stored = await credentials.readRecord(items[0]!.key)
    if (stored?.kind !== 'grant') throw new Error('Expected a push sender grant')
    expect(stored.payload).toMatchObject({ file, projectId: account.project_id })
    expect(stored.payload).not.toHaveProperty('private_key')
    expect(stored.payload).not.toHaveProperty('bearer')
    await writeFile(file, JSON.stringify({ ...account, project_id: '9999' }))
    await expect(sender.resolve()).rejects.toThrow('project changed')
    await sender.clear()
    expect(await sender.resolve()).toBeNull()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('the smoke sender reports fixed outcomes without echoing request data and never contacts a network in tests', async () => {
  const target = { projectId: '123456789', bearer: 'fixture-service-account' }
  expect(validSystemPushTarget(target)).toBe(true)
  expect(validSystemPushTarget({ projectId: 'abc', bearer: 'x' })).toBe(false)
  expect(validSystemPushTarget({ projectId: '123', bearer: 'has space' })).toBe(false)
  const calls: Array<{ url: string; init: RequestInit }> = []
  const reply = (status: number, body: unknown) => (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} })
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  expect(await sendSystemPush(target, token, reply(200, { code: '80000000' }))).toEqual({ kind: 'accepted' })
  expect(calls.at(-1)?.url).toBe('https://push-api.cloud.huawei.com/v3/123456789/messages:send')
  expect(JSON.parse(String(calls.at(-1)?.init.body)).target).toEqual({ token: [token] })
  expect(JSON.parse(String(calls.at(-1)?.init.body)).pushOptions.testMessage).toBe(true)
  expect(await sendSystemPush(target, token, reply(401, {}))).toEqual({ kind: 'http', status: 401 })
  expect(await sendSystemPush(target, token, reply(200, { code: '80100001' }))).toEqual({ kind: 'code', code: '80100001' })
  expect(await sendSystemPush(target, token, reply(200, { code: 'unexpected' }))).toEqual({ kind: 'unconfirmed' })
  expect(await sendSystemPush(target, token, async () => { throw new Error('network ' + token) })).toEqual({ kind: 'unconfirmed' })
  await expect(sendSystemPush(target, '', reply(200, {}))).rejects.toThrow('Expected projectId, bearer and a stored device token')
  const described = [describeSystemPush({ kind: 'accepted' }), describeSystemPush({ kind: 'code', code: '80100001' }), describeSystemPush({ kind: 'unconfirmed' })].join('\n')
  expect(described).not.toContain(token); expect(described).not.toContain('fixture-service-account')
})
