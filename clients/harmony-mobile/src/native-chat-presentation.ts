/** Compact transcript for the native chat. The wire journal retains all message parts. */
import type { MessageView } from './semantic-phone.ts'

interface NativeChatRow {
  readonly id: string
  readonly seq: number
  readonly role: string
  readonly text: string
  readonly processKey?: string
  readonly processText?: string
  readonly processActive?: boolean
  readonly richMounted?: boolean
  readonly richPending?: boolean
}

function textOf(message: MessageView): string {
  return message.parts.flatMap(part => part.kind === 'text' ? [part.text] : []).join('\n')
}

function assistantRow(group: readonly MessageView[], mountedMessageId: string | undefined, activeTurn: number | undefined): NativeChatRow {
  let rich: MessageView | undefined
  let plain: MessageView | undefined
  for (const message of group) {
    if (message.rich.length > 0) rich = message
    else if (!message.parts.some(part => part.kind === 'tool-call') && textOf(message).trim() !== '') plain = message
  }
  const last = group[group.length - 1]!
  const processActive = activeTurn !== undefined && last.turn === activeTurn
  const answer = processActive ? undefined : rich ?? plain
  const richMounted = !processActive && rich !== undefined && rich.id === mountedMessageId
  const processText = group.flatMap(message => message.parts.flatMap(part =>
    part.kind === 'reasoning' || (part.kind === 'text' && (message !== answer || rich !== undefined)) ? [part.text] : [],
  )).filter(text => text.trim() !== '').join('\n\n')
  const fallback = rich?.rich.flatMap(reference => reference.fallback === 'rich-block-pending' ? [] : [reference.fallback]).join('\n\n') ?? ''
  const richPending = !processActive && rich !== undefined && !richMounted && fallback === ''
  const text = (() => {
    if (answer === undefined || richMounted) return ''
    return rich === undefined ? textOf(answer) : fallback
  })()
  return {
    id: (answer ?? last).id, seq: group[0]!.seq, role: 'assistant', text,
    ...((() => {
      if (processText === '') return {}
      return { processKey: last.turn === undefined ? last.id : 'turn-' + last.turn, processText }
    })()),
    ...(processActive ? { processActive: true } : {}),
    ...(richMounted ? { richMounted: true } : {}),
    ...(richPending ? { richPending: true } : {}),
  }
}

/**
 * @param messages - admitted native conversation rows in journal order.
 * @param mountedMessageId - message whose rich result already has its own native surface.
 * @param activeTurn - durable turn still executing, if known.
 * @returns user rows and assistant rows with active process or settled results in journal order.
 */
export function nativeChatRows(messages: readonly MessageView[], mountedMessageId?: string, activeTurn?: number): readonly NativeChatRow[] {
  const rows: NativeChatRow[] = []
  let group: MessageView[] = []
  const finish = () => {
    if (group.length === 0) return
    rows.push(assistantRow(group, mountedMessageId, activeTurn))
    group = []
  }
  for (const message of messages) {
    if (message.role !== 'assistant') {
      finish()
      rows.push({ id: message.id, seq: message.seq, role: message.role, text: textOf(message) })
      continue
    }
    if (message.turn === undefined || group[0]?.turn !== message.turn) finish()
    group.push(message)
  }
  finish()
  return rows
}
