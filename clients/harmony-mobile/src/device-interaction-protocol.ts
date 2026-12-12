/** Narrow exchange for a selected Session's pending human interactions. */
import { z } from 'zod'

const requestId = z.string().uuid()
const itemId = z.string().min(1).max(256)
const body = z.string().min(1).max(8192)
const label = z.string().min(1).max(1024)
const option = z.object({ label, description: body.optional() })
/** Ordinary questions forwarded by the desktop answerer. */
export const deviceQuestionSchema = z.object({
  id: itemId,
  question: body,
  header: label.optional(),
  detail: body.optional(),
  multiSelect: z.boolean().optional(),
  options: z.array(option).max(32).optional(),
})
const questions = z.array(deviceQuestionSchema).min(1).max(16).refine(items => new Set(items.map(item => item.id)).size === items.length
  && items.every(item => item.options === undefined || new Set(item.options.map(choice => choice.label)).size === item.options.length))

/** One live request and its opaque Gateway identity. */
export const deviceInteractionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('question'), id: requestId, questions }).strict(),
  z.object({ kind: z.literal('approval'), id: requestId, toolName: label, reason: body.optional(), argumentsJson: z.string().max(32768).optional() }).strict(),
])
export type DeviceInteraction = z.infer<typeof deviceInteractionSchema>

/** Phone reply for one question batch or one approval. */
export const deviceInteractionDecisionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('question'), id: requestId, answers: z.array(z.object({
    id: itemId, selected: z.array(label).max(32), custom: z.string().max(8192).optional(),
  }).strict()).min(1).max(16) }).strict(),
  z.object({ kind: z.literal('approval'), id: requestId, outcome: z.enum(['allowed-once', 'rejected']) }).strict(),
])
export type DeviceInteractionDecision = z.infer<typeof deviceInteractionDecisionSchema>

/** Phone requests require an explicitly selected Session. */
export const deviceInteractionRequestSchema = z.discriminatedUnion('method', [
  z.object({ method: z.literal('interactions'), sessionId: itemId }).strict(),
  z.object({ method: z.literal('interaction-decide'), sessionId: itemId, decision: deviceInteractionDecisionSchema }).strict(),
])
export type DeviceInteractionRequest = z.infer<typeof deviceInteractionRequestSchema>

/** Maximum complete interaction response in UTF-8 bytes. */
export const deviceInteractionReplyBytes = 64 * 1024

/** Capability status and bounded pending requests for the current Session. */
export const deviceInteractionsReplySchema = z.object({ enabled: z.boolean(), items: z.array(deviceInteractionSchema).max(8) }).strict()
/** Submission acknowledgement; stale includes a request already answered on desktop. */
export const deviceInteractionResultSchema = z.object({ outcome: z.enum(['accepted', 'stale', 'denied', 'invalid']) }).strict()
