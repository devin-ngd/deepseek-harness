/** Push token of one paired phone, stored in the existing credentials provider under the binding signature that authorized its delivery. */
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-app-boot'
import { credentialKey, type CredentialKey, type CredentialRecord } from '@deepseek-ai/dsh-credentials'
import { deviceBindingSchema, type DeviceBinding } from '../../src/device-binding-protocol.ts'
import { pushTokenSchema } from '../../src/device-push-protocol.ts'

const record = z.object({ schema: z.literal('harmony-device-push-token/1'), bindingId: z.string().min(1).max(256), epoch: z.number().int().positive(),
  desktopCredentialId: z.string().min(1).max(256), credentialId: z.string().min(1).max(256), phonePublicSpki: z.string().min(1).max(342),
  token: pushTokenSchema, registeredAt: z.number().int().nonnegative() }).strict()
type Stored = z.infer<typeof record>

/** The binding signature a stored token must still match: identity, epoch and both credential ids. */
function signature(binding: DeviceBinding): Pick<Stored, 'bindingId' | 'epoch' | 'desktopCredentialId' | 'credentialId' | 'phonePublicSpki'> {
  return { bindingId: binding.bindingId, epoch: binding.epoch, desktopCredentialId: binding.desktopCredentialId, credentialId: binding.credentialId, phonePublicSpki: binding.phonePublicSpki }
}

/** Credentials-backed push token store; the token is readable only through a currently valid, unrevoked binding. */
export class DevicePushRegistration {
  private readonly key: CredentialKey
  private blocked = false
  /** @param ctx - actual desktop profile with its existing isolated credentials provider. @param desktopId - exact original desktop instance. @param deviceId - exact original phone. */
  constructor(private readonly ctx: Context, private readonly desktopId: string, private readonly deviceId: string) {
    if (ctx.get('profileContext')?.name !== 'desktop') throw new Error('device push storage profile denied')
    this.key = credentialKey('harmony-device-push-v1', 'push-' + createHash('sha256').update(JSON.stringify([desktopId, 'desktop', deviceId])).digest('hex'))
  }
  private available(): void { if (this.blocked || this.ctx.get('profileContext')?.name !== 'desktop') throw new Error('device push storage blocked') }
  private parse(value: CredentialRecord | undefined): Stored | null {
    if (value === undefined) return null
    if (value.kind !== 'grant') throw new Error('device push storage record denied')
    const stored = record.parse(value.payload)
    return stored
  }
  private valid(binding: DeviceBinding): DeviceBinding {
    const parsed = deviceBindingSchema.parse(binding)
    if (parsed.desktopId !== this.desktopId || parsed.profileId !== 'desktop' || parsed.deviceId !== this.deviceId || parsed.revoked) throw new Error('device push binding denied')
    return parsed
  }
  /** @returns whether a token is stored for the current binding signature; never the token. */
  async registered(binding: DeviceBinding): Promise<boolean> { return this.resolve(binding) !== null }
  /**
   * @param binding - current desktop-visible binding record. @returns the token only while the stored signature still equals the
   * binding's identity, epoch and credentials; a revoked or rebound device receives null and nothing is deleted implicitly.
   */
  async resolve(binding: DeviceBinding): Promise<string | null> {
    this.available(); const current = this.valid(binding), stored = this.parse(await this.ctx.credentials.readRecord(this.key)); this.available()
    if (stored === null) return null
    const expected = signature(current)
    return (Object.keys(expected) as Array<keyof typeof expected>).every(field => stored[field] === expected[field]) ? stored.token : null
  }
  /** @param binding - authenticated binding that delivered the token. @param token - opaque Push Kit token. @returns after the token replaces the previous one under this binding signature. */
  async register(binding: DeviceBinding, token: string, now: number): Promise<void> {
    this.available(); const current = this.valid(binding), parsed = pushTokenSchema.parse(token)
    const next: Stored = { schema: 'harmony-device-push-token/1', ...signature(current), token: parsed, registeredAt: now }
    await this.ctx.credentials.modifyRecord(this.key, async () => ({ kind: 'grant' as const, payload: next }))
    this.available()
  }
  /** @returns after the stored token is removed; revocation and rebinding call this so an old token is never reused. */
  async clear(): Promise<void> { this.available(); await this.ctx.credentials.deleteRecord(this.key); this.available() }
}
