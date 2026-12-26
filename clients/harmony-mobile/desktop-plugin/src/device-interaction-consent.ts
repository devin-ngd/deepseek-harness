/** Desktop-local opt-in for phone questions and one-time tool decisions, pinned to a signed binding. */
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import { z } from 'zod'
import { deviceBindingSchema } from '../../src/device-binding-protocol.ts'

const record = z.object({ schema: z.literal('harmony-device-interaction-consent/1'), signature: deviceBindingSchema.shape.signature }).strict()

interface ConsentStatus {
  present: boolean
  valid: boolean
  matchesBinding: boolean
  validity: 'until-revoked' | 'none'
  reason: 'granted' | 'missing' | 'signature-mismatch' | 'malformed' | 'not-bound'
}

/** A separate credentials record grants interaction without replacing the original pairing. */
export class DeviceInteractionConsent {
  private readonly key
  private generation = 0
  private blocked = false

  /** @param ctx - desktop credentials owner. @param desktopId - paired desktop. @param deviceId - paired phone. */
  constructor(private readonly ctx: Context, desktopId: string, deviceId: string) {
    this.key = credentialKey('harmony-device-interaction-consent-v1', 'device-' + createHash('sha256').update(JSON.stringify([desktopId, 'desktop', deviceId])).digest('hex'))
  }

  /** @param signature - current signed binding. @returns a synchronous consent check for the admitted operation. */
  async authorize(signature: string): Promise<() => boolean> {
    const generation = this.generation
    if (!this.available(generation)) return () => false
    const { matchesBinding } = await this.inspect(signature)
    return () => matchesBinding && this.available(generation)
  }

  /** @param signature - active binding signature, if paired. @returns persisted consent status with no credential payload. */
  async inspect(signature?: string): Promise<ConsentStatus> {
    const value = await this.ctx.credentials.readRecord(this.key)
    const grant = value?.kind === 'grant' ? record.safeParse(value.payload).data : undefined
    const matchesBinding = grant !== undefined && grant.signature === signature
    return {
      present: value !== undefined,
      valid: grant !== undefined,
      matchesBinding,
      validity: grant === undefined ? 'none' : 'until-revoked',
      reason: (() => {
        if (value === undefined) return 'missing'
        if (grant === undefined) return 'malformed'
        if (signature === undefined) return 'not-bound'
        return matchesBinding ? 'granted' : 'signature-mismatch'
      })(),
    }
  }

  /** @param signature - confirmed binding signature, or undefined to withdraw. @returns after the local opt-in is stored or cleared. */
  async write(signature: string | undefined): Promise<void> {
    if (this.ctx.get('profileContext')?.name !== 'desktop') throw new Error('Device interaction consent profile denied')
    this.generation++
    this.blocked = true
    if (signature === undefined) await this.ctx.credentials.deleteRecord(this.key)
    else await this.ctx.credentials.modifyRecord(this.key, async () => ({
      kind: 'grant', payload: record.parse({ schema: 'harmony-device-interaction-consent/1', signature }),
    }))
    this.blocked = false
  }

  private available(generation: number): boolean {
    return !this.blocked && this.generation === generation && this.ctx.get('profileContext')?.name === 'desktop'
  }
}
