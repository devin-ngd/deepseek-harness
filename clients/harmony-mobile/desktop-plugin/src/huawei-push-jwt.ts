/** Local Huawei Push Kit service-account signing. Only the resulting short-lived bearer reaches Huawei. */
import { constants, createPrivateKey, sign } from 'node:crypto'
import { z } from 'zod'
import type { SystemPushTarget } from '../../src/system-push-send.ts'

const endpoint = 'https://oauth-login.cloud.huawei.com/oauth2/v3/token'
const credentials = z.object({
  project_id: z.string().regex(/^\d{1,32}$/),
  key_id: z.string().min(1).max(256),
  sub_account: z.string().regex(/^\d{1,32}$/),
  private_key: z.string().min(1).max(16384),
  token_uri: z.literal(endpoint),
})

/** @param input - locally parsed service-account JSON. @param now - UTC epoch milliseconds. @returns a PS256 bearer valid for one hour. */
export function signHuaweiPushTarget(input: unknown, now: number): SystemPushTarget {
  const parsed = credentials.safeParse(input)
  if (!parsed.success) throw new Error('Invalid Huawei Push Kit service-account JSON')
  const account = parsed.data
  const issued = Math.floor(now / 1000)
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const header = encode({ kid: account.key_id, typ: 'JWT', alg: 'PS256' })
  const claims = encode({ aud: endpoint, iss: account.sub_account, iat: issued, exp: issued + 3600 })
  const message = `${header}.${claims}`
  try {
    const key = createPrivateKey(account.private_key)
    if (key.asymmetricKeyType !== 'rsa') throw new Error('Expected RSA key')
    const signature = sign('sha256', Buffer.from(message), { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 })
    return { projectId: account.project_id, bearer: `${message}.${signature.toString('base64url')}` }
  } catch (error) {
    void error
    throw new Error('Huawei Push Kit service-account signing failed')
  }
}
