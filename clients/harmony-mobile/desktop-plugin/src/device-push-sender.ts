/** Real Push Kit sender coordinates of one paired phone, stored in the existing credentials provider; the service-account token never returns to a caller, sender or log. */
import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { signHuaweiPushTarget } from './huawei-push-jwt.ts'
import { z } from 'zod'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-app-boot'
import { credentialKey, type CredentialKey } from '@deepseek-ai/dsh-credentials'
import { validSystemPushTarget, type SystemPushTarget } from '../../src/system-push-send.ts'

const record = z.object({ schema: z.literal('harmony-device-push-sender/1'), projectId: z.string().regex(/^\d{1,32}$/), bearer: z.string().min(1).max(4096).regex(/^[A-Za-z0-9._~-]+$/), configuredAt: z.number().int().nonnegative() }).strict()
const localFile = z.string().max(4096).refine(path => isAbsolute(path) && !/^[\\/]{2}/.test(path))
const serviceAccountRecord = z.object({ schema: z.literal('harmony-device-push-service-account/1'), file: localFile, projectId: z.string().regex(/^\d{1,32}$/), configuredAt: z.number().int().nonnegative() }).strict()
const serviceAccountInput = z.object({ serviceAccountFile: serviceAccountRecord.shape.file }).strict()

async function readTarget(file: string, now: number): Promise<SystemPushTarget> {
  try {
    const handle = await open(file, 'r')
    try {
      const metadata = await handle.stat()
      if (!metadata.isFile() || metadata.size > 32768) throw new Error('Invalid credential file')
      const buffer = Buffer.alloc(32769)
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
      if (bytesRead > 32768) throw new Error('Invalid credential file')
      return signHuaweiPushTarget(JSON.parse(buffer.toString('utf8', 0, bytesRead)), now)
    } finally { await handle.close() }
  } catch (error) {
    void error
    throw new Error('Huawei Push Kit service-account file is unavailable or invalid')
  }
}

/** Credentials-backed sender store, scoped to the same desktop instance and phone as the device push token. */
export class DevicePushSender {
  private readonly key: CredentialKey
  private blocked = false
  /** @param ctx - actual desktop profile with its existing isolated credentials provider. @param desktopId - exact original desktop instance. @param deviceId - exact original phone. */
  constructor(private readonly ctx: Context, desktopId: string, deviceId: string) {
    if (ctx.get('profileContext')?.name !== 'desktop') throw new Error('device push sender profile denied')
    this.key = credentialKey('harmony-device-push-v1', 'sender-' + createHash('sha256').update(JSON.stringify([desktopId, 'desktop', deviceId])).digest('hex'))
  }
  private available(): void { if (this.blocked || this.ctx.get('profileContext')?.name !== 'desktop') throw new Error('device push sender blocked') }
  /** @returns the stored sender coordinates for one send, or null when no sender is configured; the bearer never leaves this process. */
  async resolve(): Promise<SystemPushTarget | null> {
    this.available(); const value = await this.ctx.credentials.readRecord(this.key); this.available()
    if (value === undefined) return null
    if (value.kind !== 'grant') throw new Error('device push sender record denied')
    const account = serviceAccountRecord.safeParse(value.payload)
    if (account.success) {
      const target = await readTarget(account.data.file, Date.now())
      this.available()
      if (target.projectId !== account.data.projectId) throw new Error('Huawei Push Kit service-account project changed')
      return target
    }
    const stored = record.parse(value.payload)
    return { projectId: stored.projectId, bearer: stored.bearer }
  }
  /** @param input - local service-account path or legacy push coordinates. @param now - trusted clock. @returns after replacing the previous sender configuration. */
  async configure(input: unknown, now: number): Promise<void> {
    this.available()
    const account = serviceAccountInput.safeParse(input)
    let next: z.infer<typeof record> | z.infer<typeof serviceAccountRecord>
    if (account.success) {
      const file = account.data.serviceAccountFile, target = await readTarget(file, now)
      next = { schema: 'harmony-device-push-service-account/1', file, projectId: target.projectId, configuredAt: now }
    } else {
      if (!validSystemPushTarget(input)) throw new Error('Expected a local serviceAccountFile or projectId and bearer.')
      next = record.parse({ schema: 'harmony-device-push-sender/1', projectId: input.projectId, bearer: input.bearer, configuredAt: now })
    }
    this.available()
    await this.ctx.credentials.modifyRecord(this.key, async () => ({ kind: 'grant' as const, payload: next }))
    this.available()
  }
  /** @returns after the stored sender is removed; revocation and unpairing call this so a later binding cannot reuse the sender silently. */
  async clear(): Promise<void> { this.available(); await this.ctx.credentials.deleteRecord(this.key); this.available() }
}
