/** Fixed push token registration vocabulary shared by the phone and the desktop carrier; the token is opaque Push Kit output. */
import { z } from 'zod'
import { fields } from './link-protocol.ts'

/** Push Kit tokens are opaque non-blank ASCII without whitespace; the bound only rejects runaway input, never a token shape. */
export const pushTokenSchema = z.string().min(1).max(4096).regex(/^[A-Za-z0-9._:=-]+$/)
/** Phone request body of the `push-register` carrier method; no device, binding or route field is accepted from the phone. */
export const pushRegisterRequestSchema = z.object({ token: pushTokenSchema }).strict()
/** Desktop acknowledgement. `registered` means the token is stored under the authenticated binding; `unavailable` leaves nothing stored. */
export const pushRegisterReplySchema = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('registered'), epoch: z.number().int().positive() }).strict(),
  z.object({ outcome: z.literal('unavailable') }).strict(),
])
export type PushRegisterReply = z.infer<typeof pushRegisterReplySchema>

/** @param candidate - decrypted `push-register` method value. @returns the validated token; a body with any extra field is rejected. */
export function parsePushRegister(candidate: unknown): string {
  return pushRegisterRequestSchema.parse(fields(candidate, ['token'])).token
}
