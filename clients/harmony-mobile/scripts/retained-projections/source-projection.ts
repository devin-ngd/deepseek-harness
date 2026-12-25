/** Pure alpha.4 authored-source selection and projection; digest implementations supply no Host access. */
import { z } from 'zod'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Branded } from '@deepseek-ai/dsh-brand'
import { SessionSeq } from '@deepseek-ai/dsh-session/types'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import type { SessionMessageProjection } from '@deepseek-ai/dsh-session/surface'
import type { AssistantMessage, Message } from '@deepseek-ai/dsh-llm'
import { authoredBlockId, authoredContent, authoredFences } from './authored.ts'
import type { AuthoredContent } from './authored.ts'
import type { RichBlockId } from './types.ts'
/** SHA-256 of UTF-8 source, returned as lowercase hexadecimal. */
export type RichSourceDigest = (source: string) => string
/** Immutable source selection; possession alone grants no cross-Session access. */
export type RichSourceRef = Branded<'rich-inline-source'>
/** Original text occurrence and its independently reproducible publication identity. */
export interface RichSourceTarget {
  readonly seq: SessionSeq
  readonly partIndex: number
  readonly start: number
  readonly end: number
  readonly sourceHash: string
  readonly sourceRef: RichSourceRef
  readonly blockId: RichBlockId
  readonly renderRevision: 1
  readonly dataRevision: 1
}
declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /** Replace settled rich-html occurrences in future model requests with scoped source references.
     * Original messages, stream records, identities, and tool associations remain unchanged.
     * Targets identify complete unique authored fences by original sequence, position and SHA-256.
     * Replay requires the rich-inline interpreter; omission changes model-visible history.
     * @messageProjection
     */
    'rich-inline/source-offload': { targets: RichSourceTarget[] }
  }
}
const index = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const targetSchema = z.object({ seq: index.transform(SessionSeq), partIndex: index, start: index, end: index,
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/u),
  sourceRef: z.string().regex(/^source-[a-f0-9]{64}$/u).transform(value => brandString<RichSourceRef>(value)),
  blockId: z.string().min(1).transform(value => brandString<RichBlockId>(value)),
  renderRevision: z.literal(1), dataRevision: z.literal(1),
}).strict()
/** Persisted decisions reject unknown fields and malformed source identities. */
export const richSourceDecisionSchema = z.object({ targets: z.array(targetSchema).nonempty() }).strict()
/**
 * Derive a reference from the original publication and source digest.
 * @param message - original publication.
 * @param partIndex - original text position.
 * @param start - fence offset.
 * @param sourceHash - digest of the authored source.
 * @param hash - UTF-8 SHA-256 implementation.
 * @returns immutable scoped source reference.
 */
export function richSourceReference(message: AssistantMessage, partIndex: number, start: number, sourceHash: string, hash: RichSourceDigest): RichSourceRef {
  return brandString<RichSourceRef>(`source-${hash(JSON.stringify([message.id, partIndex, start, sourceHash]))}`)
}
/**
 * Verify one immutable authored occurrence before projection or source reads.
 * @param event - original immutable publication, or undefined when missing.
 * @param target - persisted position and identity.
 * @param hash - UTF-8 SHA-256 implementation.
 * @returns original content; missing, changed or ambiguous sources throw.
 */
export function selectRichSource(event: SessionEvent | undefined, target: RichSourceTarget, hash: RichSourceDigest): AuthoredContent {
  if (event?.type !== 'assistant/message' || event.data.interrupted === true || event.data.message.source.replayState !== undefined) {
    throw new Error('rich-inline/source-offload: target is not an eligible settled Assistant message')
  }
  const part = event.data.message.content[target.partIndex]
  const fence = part?.type === 'text' ? authoredFences(part.text).find(item => item.start === target.start && item.end === target.end) : undefined
  const code = fence === undefined ? null : authoredContent(fence.source)
  if (fence === undefined || code === null || hash(fence.source) !== target.sourceHash
    || richSourceReference(event.data.message, target.partIndex, target.start, target.sourceHash, hash) !== target.sourceRef
    || authoredBlockId(event.data.message.id, code.key) !== target.blockId) {
    throw new Error('rich-inline/source-offload: source position, hash or block identity mismatch')
  }
  const matchingKeys = event.data.message.content.flatMap(item => item.type === 'text'
    ? authoredFences(item.text).filter(candidate => authoredContent(candidate.source)?.key === code.key) : [])
  if (matchingKeys.length !== 1) throw new Error('rich-inline/source-offload: duplicate authored block key')
  return code
}
/** Pure validation preserves identities and other projections; originals never acquire placeholders. */
/**
 * Create the authored-source interpreter used by Host and browser surfaces.
 * @param hash - synchronous UTF-8 SHA-256.
 * @returns validated interpreter; originals remain immutable.
 */
export function createRichSourceProjection(hash: RichSourceDigest): SessionMessageProjection<'rich-inline/source-offload'> { return {
  type: 'rich-inline/source-offload',
  project(event, context) {
    const { targets } = richSourceDecisionSchema.parse(event.data)
    const changed = new Map<SessionSeq, Message>()
    const seen = new Set<string>()
    for (const target of [...targets].sort((a, b) => b.start - a.start)) {
      const key = `${target.seq}:${target.partIndex}:${target.start}`
      if (seen.has(key) || !context.nodes.includes(target.seq)) throw new Error('rich-inline/source-offload: duplicate or absent surface target')
      seen.add(key)
      const original = context.events[target.seq - context.baseSeq]
      selectRichSource(original, target, hash)
      if (original?.type !== 'assistant/message') throw new Error('rich-inline/source-offload: missing original message')
      const message = changed.get(target.seq) ?? context.messages.get(target.seq) ?? original.data.message
      const part = message.content[target.partIndex]
      const originalPart = original.data.message.content[target.partIndex]
      if (message.role !== 'assistant' || part?.type !== 'text' || originalPart?.type !== 'text'
        || part.text.slice(target.start, target.end) !== originalPart.text.slice(target.start, target.end)) {
        throw new Error('rich-inline/source-offload: another projection changed the selected occurrence')
      }
      const text = `${part.text.slice(0, target.start)}[Rich artifact ${target.blockId}; render revision 1; data revision 1; sourceRef ${target.sourceRef}. Read source or values with rich_inline_read.]${part.text.slice(target.end)}`
      changed.set(target.seq, { ...message, content: message.content.map((item, position) => position === target.partIndex ? { type: 'text', text } : item) })
    }
    return changed
  },
}

}
