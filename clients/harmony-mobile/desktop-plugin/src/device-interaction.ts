/** In-process projection and decision checks for explicitly authorized paired-phone interactions. */
import type { Context } from '@deepseek-ai/cordis'
import type { RemoteEventParticipantPolicy } from '@deepseek-ai/dsh-api-gateway'
import { z } from 'zod'
import { deviceInteractionReplyBytes, deviceInteractionSchema, type DeviceInteraction, type DeviceInteractionRequest } from '../../src/device-interaction-protocol.ts'
import { id } from '../../src/protocol.ts'

type Frame = Parameters<RemoteEventParticipantPolicy['admits']>[0]
const ordinaryQuestion = z.object({ intent: z.undefined().optional() }).passthrough()
const callId = z.string().min(1)
const questionRequest = z.object({ toolCallId: callId.optional(), wait: z.object({ callId, timed: z.boolean().optional() }).optional(), questions: z.array(ordinaryQuestion) })
  .refine(request => request.toolCallId !== undefined || request.wait !== undefined)
const approvalRequest = z.object({ callId, toolName: z.string(), argumentsJson: z.string().optional(), reason: z.string().optional(), displayReason: z.object({ en: z.string(), zh: z.string().optional() }).passthrough().optional() })

function project(frame: Frame): DeviceInteraction | undefined {
  if (frame.event === 'user-questions/request') {
    const request = questionRequest.safeParse(frame.request)
    if (!request.success) return undefined
    const result = deviceInteractionSchema.safeParse({ kind: 'question', id: frame.eventId, questions: request.data.questions })
    return result.success ? result.data : undefined
  }
  if (frame.event !== 'approval/request') return undefined
  const request = approvalRequest.safeParse(frame.request)
  if (!request.success) return undefined
  const { toolName, reason, displayReason, argumentsJson } = request.data
  const detail = displayReason?.zh ?? displayReason?.en ?? reason
  let completeArguments: string | undefined
  if (argumentsJson !== undefined && Buffer.byteLength(argumentsJson, 'utf8') <= 32768) {
    try { JSON.parse(argumentsJson); completeArguments = argumentsJson } catch (error) { void error }
  }
  const result = deviceInteractionSchema.safeParse({ kind: 'approval', id: frame.eventId, toolName, ...(detail === undefined ? {} : { reason: detail }), ...(completeArguments === undefined ? {} : { argumentsJson: completeArguments }) })
  return result.success ? result.data : undefined
}

function bounded(item: DeviceInteraction): boolean {
  return Buffer.byteLength(JSON.stringify({ enabled: true, items: [item] })) <= deviceInteractionReplyBytes
}

/** An exact selected Session with a current ticket and independently approved interaction scope. */
export class DeviceInteractionAccess {
  /** @param ctx - desktop Host context with Gateway and Agent registry. */
  constructor(private readonly ctx: Context) {}

  /** @param request - parsed phone operation. @param active - synchronous check of the selected peer, consent, and ticket lifetime. @returns a current snapshot or the authoritative decision acknowledgement. */
  request(request: DeviceInteractionRequest, active: () => boolean) {
    const gateway = this.ctx.typertGateway
    if (!active() || typeof gateway.registerRemoteEventParticipant !== 'function') return request.method === 'interactions' ? { enabled: false, items: [] } : { outcome: 'denied' as const }
    const participant = gateway.registerRemoteEventParticipant({
      admits: (frame, subject) => {
        if (!active()) return false
        const agent = this.ctx.agents.get(id<'SessionId'>(frame.agentId))
        if (agent === undefined || subject !== agent || agent.session.id !== request.sessionId || agent.session.header.origin === 'subagent') return false
        const item = project(frame)
        return item !== undefined && bounded(item)
      },
      accepts: (frame, value) => {
        const item = project(frame)
        return item?.kind === 'approval' ? value === 'rejected' || value === 'allowed-once' && item.argumentsJson !== undefined
          : item?.kind === 'question' && validAnswers(item, value)
      },
    })
    try {
      const frames = participant.pending()
      if (request.method === 'interactions') {
        const items: DeviceInteraction[] = []
        for (const frame of frames) {
          const item = project(frame)
          if (item === undefined) continue
          if (Buffer.byteLength(JSON.stringify({ enabled: true, items: [...items, item] })) > deviceInteractionReplyBytes) break
          items.push(item)
          if (items.length === 8) break
        }
        return { enabled: true, items }
      }
      const { decision } = request
      const frame = frames.find(item => item.eventId === decision.id)
      const item = frame === undefined ? undefined : project(frame)
      if (frame === undefined || item === undefined) return { outcome: 'stale' as const }
      if (item.kind !== decision.kind) return { outcome: 'invalid' as const }
      if (decision.kind === 'approval' && decision.outcome === 'allowed-once' && item.kind === 'approval' && item.argumentsJson === undefined) return { outcome: 'denied' as const }
      const value = decision.kind === 'approval' ? decision.outcome : { answers: decision.answers }
      if (item.kind === 'question' && !validAnswers(item, value)) return { outcome: 'invalid' as const }
      return { outcome: participant.answer(frame.eventId, value) ? 'accepted' as const : 'stale' as const }
    } finally {
      participant.dispose()
    }
  }
}

const answer = z.object({ answers: z.array(z.object({ id: z.string(), selected: z.array(z.string()), custom: z.string().optional() }).strict()) }).strict()
function validAnswers(item: Extract<DeviceInteraction, { kind: 'question' }>, value: unknown): boolean {
  const parsed = answer.safeParse(value)
  if (!parsed.success || parsed.data.answers.length !== item.questions.length) return false
  const byId = new Map(parsed.data.answers.map(row => [row.id, row]))
  return item.questions.every(question => {
    const row = byId.get(question.id)
    if (row === undefined || new Set(row.selected).size !== row.selected.length) return false
    if (!question.multiSelect && (row.selected.length > 1 || row.selected.length === 1 && row.custom !== undefined)) return false
    return row.selected.every(label => question.options?.some(option => option.label === label) === true)
  })
}
