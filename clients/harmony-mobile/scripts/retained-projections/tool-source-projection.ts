/** Pure alpha.4 tool-source selection and projection; no Node or host bridge imports. */
import { z } from 'zod'
import { brandString } from '@deepseek-ai/dsh-brand'
import { SessionSeq } from '@deepseek-ai/dsh-session/types'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import type { SessionMessageProjection } from '@deepseek-ai/dsh-session/surface'
import type { Message, AssistantMessage } from '@deepseek-ai/dsh-llm'
import type { RichBlockId } from './types.ts'
import type { RichSourceRef, RichSourceDigest } from './source-projection.ts'
interface RichToolSourceSelection {
  readonly original: Extract<SessionEvent, { readonly type: 'assistant/message' }>
  readonly part: Extract<AssistantMessage['content'][number], { readonly type: 'tool-call' }>
  readonly input: z.infer<typeof publishSchema> | z.infer<typeof richToolUpdateSchema>
}

const index = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const revision = index.min(1)
const blockId = z.string().min(1).transform(value => brandString<RichBlockId>(value))
/** Immutable publication fields retained by rich_inline_read. */
export const richToolSourceFields = ['html', 'css', 'js', 'fallbackText', 'values'] as const
const values = z.record(z.string(), z.json())
const publishSchema = z.object({ blockId: z.string().optional(), expectedRenderRevision: revision.optional(),
  html: z.string(), css: z.string(), js: z.string(), fallbackText: z.string(), stateSchemaVersion: revision,
  values: values.optional() }).strict()
/** Strict update input shared by settlement selection and Host offload scheduling. */
export const richToolUpdateSchema = z.object({ blockId: z.string(), expectedRenderRevision: revision, expectedDataRevision: revision,
  fallbackText: z.string(), values }).strict()
/** Successful publication metadata shared by scheduling and immutable selection. */
export const richToolOutcomeSchema = z.object({ richInline: z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('publish'), blockId, renderRevision: revision, dataRevision: revision, marker: z.string() }).strict(),
  z.object({ kind: z.literal('data'), blockId, dataRevision: revision }).strict(),
]) }).strict()
const targetSchema = z.object({ seq: index.transform(SessionSeq), partIndex: index, resultSeq: index.transform(SessionSeq),
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/u),
  sourceRef: z.string().regex(/^source-[a-f0-9]{64}$/u).transform(value => brandString<RichSourceRef>(value)),
  blockId, renderRevision: revision, dataRevision: revision }).strict()
/** Persisted tool decisions reject unknown fields and malformed settlement identities. */
export const richToolDecisionSchema = z.object({ targets: z.array(targetSchema).nonempty() }).strict()

/** Original invocation and successful result identify one immutable confirmed revision. */
export interface RichToolSourceTarget {
  readonly seq: SessionSeq
  readonly partIndex: number
  readonly resultSeq: SessionSeq
  readonly sourceHash: string
  readonly sourceRef: RichSourceRef
  readonly blockId: RichBlockId
  readonly renderRevision: number
  readonly dataRevision: number
}
declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /** Replace successful publication/state arguments in future requests with immutable references.
     * Original arguments and results remain in the audit; failed or unsettled calls retain their content.
     * Replay requires the rich-inline interpreter and validates the causally paired result metadata.
     * @messageProjection
     */
    'rich-inline/tool-offload': { targets: RichToolSourceTarget[] }
  }
}
/**
 * Derive an immutable reference for one confirmed tool revision.
 * @param target - original immutable tool and result identity.
 * @param hash - UTF-8 SHA-256 implementation.
 * @returns scoped immutable reference.
 */
export function richToolSourceReference(target: Omit<RichToolSourceTarget, 'sourceRef'>, hash: RichSourceDigest): RichSourceRef {
  return brandString<RichSourceRef>(`source-${hash(JSON.stringify(target))}`)
}
/**
 * Validate the original invocation and causally associated successful result.
 * @param events - immutable audit containing invocation and successful result.
 * @param target - persisted settlement identity.
 * @param hash - UTF-8 SHA-256 implementation.
 * @returns original input and invocation; missing, failed or changed associations throw.
 */
export function selectRichToolSource(events: readonly SessionEvent[], target: RichToolSourceTarget, hash: RichSourceDigest): RichToolSourceSelection {
  const original = events.find(event => event.seq === target.seq)
  const result = events.find(event => event.seq === target.resultSeq)
  if (original?.type !== 'assistant/message' || original.data.interrupted === true
    || original.data.message.source.replayState !== undefined || result?.type !== 'tool/result'
    || result.data.message.isError === true || result.data.error !== undefined) throw new Error('rich-inline/tool-offload: ineligible settlement')
  const part = original.data.message.content[target.partIndex]
  if (part?.type !== 'tool-call' || !['rich_inline_publish', 'rich_inline_update'].includes(part.name)) throw new Error('rich-inline/tool-offload: invalid invocation')
  const calls = events.filter(event => event.type === 'tool/call' && event.data.callId === part.id
    && event.data.turn === original.data.turn && event.data.step === original.data.step)
  const call = calls[0]
  if (calls.length !== 1 || call?.type !== 'tool/call' || call.data.name !== part.name || call.data.arguments !== part.arguments
    || result.data.message.toolCallId !== part.id || result.data.turn !== call.data.turn || result.data.step !== call.data.step
    || !(original.seq < call.seq && call.seq < result.seq) || hash(part.arguments) !== target.sourceHash) throw new Error('rich-inline/tool-offload: invocation association or hash mismatch')
  const input = part.name === 'rich_inline_publish' ? publishSchema.parse(JSON.parse(part.arguments)) : richToolUpdateSchema.parse(JSON.parse(part.arguments))
  const outcome = richToolOutcomeSchema.parse(result.data.meta).richInline
  const renderRevision = outcome.kind === 'publish' ? outcome.renderRevision : richToolUpdateSchema.parse(input).expectedRenderRevision
  if (outcome.kind !== (part.name === 'rich_inline_publish' ? 'publish' : 'data') || outcome.blockId !== target.blockId
    || input.blockId !== undefined && input.blockId !== target.blockId || renderRevision !== target.renderRevision
    || outcome.dataRevision !== target.dataRevision
    || part.name === 'rich_inline_update' && richToolUpdateSchema.parse(input).expectedDataRevision + 1 !== target.dataRevision) throw new Error('rich-inline/tool-offload: confirmed revision mismatch')
  const { sourceRef, ...identity } = target
  if (richToolSourceReference(identity, hash) !== sourceRef) throw new Error('rich-inline/tool-offload: reference mismatch')
  return { original, part, input }
}

/** Pure argument projection preserves tool identities, result pairing and other message projections. */
/**
 * Create the tool-source interpreter shared by Host and browser readers.
 * @param hash - synchronous UTF-8 SHA-256.
 * @returns interpreter requiring the original successful tool settlement.
 */
export function createRichToolSourceProjection(hash: RichSourceDigest): SessionMessageProjection<'rich-inline/tool-offload'> { return {
  type: 'rich-inline/tool-offload',
  project(event, context) {
    const changed = new Map<SessionSeq, Message>()
    const seen = new Set<string>()
    for (const target of richToolDecisionSchema.parse(event.data).targets) {
      const key = `${target.seq}:${target.partIndex}`
      if (seen.has(key) || !context.nodes.includes(target.seq)) throw new Error('rich-inline/tool-offload: duplicate or absent surface target')
      seen.add(key)
      const { original, part, input } = selectRichToolSource(context.events.filter(item => item.seq < event.seq), target, hash)
      const message = changed.get(target.seq) ?? context.messages.get(target.seq) ?? original.data.message
      const current = message.content[target.partIndex]
      if (message.role !== 'assistant' || current?.type !== 'tool-call' || current.id !== part.id || current.name !== part.name
        || current.arguments !== part.arguments) throw new Error('rich-inline/tool-offload: another projection changed the invocation')
      const retained = Object.fromEntries(Object.entries(input).filter(([field]) => !richToolSourceFields.includes(field as typeof richToolSourceFields[number])))
      const argumentsText = JSON.stringify({ ...retained, richSource: { sourceRef: target.sourceRef, blockId: target.blockId,
        renderRevision: target.renderRevision, dataRevision: target.dataRevision,
        fields: richToolSourceFields.filter(field => field in input) } })
      changed.set(target.seq, { ...message, content: message.content.map((item, position) => position === target.partIndex
        ? { ...current, arguments: argumentsText } : item) })
    }
    return changed
  },
}

}
