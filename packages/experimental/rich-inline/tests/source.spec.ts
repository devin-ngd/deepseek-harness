/** Source references reduce derived requests without replacing immutable publication facts. */
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createLiveSession, createUnpublishedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { createAssistantMessage } from '@deepseek-ai/dsh-llm'
import { SessionId, SessionSeq, SessionLogOffset } from '@deepseek-ai/dsh-session'
import { sessionFormatCatalog } from '@deepseek-ai/dsh-session-format-catalog'
import type { RichSourceTarget } from '../src/host/source.ts'
import { installRichSourceOffload, offloadRichSources, readRichSource, richSourceProjection } from '../src/host/source.ts'

const code = { key: 'result', html: '<div>Mnemo synthetic rows</div>'.repeat(80), css: 'div{color:CanvasText}',
  js: 'window.localFilter = value => value', fallbackText: 'Mnemo rows', stateSchemaVersion: 1,
  values: { rows: ['synthetic', 'only'] } }
async function fixtureContext(): Promise<Context> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(MemorySessionDataService)
  return ctx
}

async function fixture() {
  const session = await createUnpublishedSession(await fixtureContext(), {
    id: SessionId('source-fixed'),
    projections: [richSourceProjection],
  })
  const text = 'before\n```rich-html\n' + JSON.stringify(code) + '\n```\nafter'
  const message = createAssistantMessage({ content: [{ type: 'text', text }, { type: 'text', text: 'unchanged' }],
    source: { provider: 'fixed', model: 'fixed' } })
  const event = session.append('assistant/message', { turn: 1, step: 1, message, stream: [] }, { surfaceOp: 'append' })
  const declared = () => {
    const decision = session.snapshotEvents().findLast(item => item.type === 'rich-inline/source-offload')
    if (decision?.type !== 'rich-inline/source-offload' || decision.data.targets[0] === undefined) throw new Error('missing selection')
    return decision.data.targets[0]
  }
  return { session, message, event, text, declared }
}

describe('authored source offload', () => {
  it('validates detached history only while its owning interpreter is installed', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(SessionStore)
      await ctx.plugin(MemorySessionDataService)
      const session = await createUnpublishedSession(await fixtureContext(), {
        id: SessionId('source-catalog'),
        projections: [richSourceProjection],
      })
      session.append('turn/start', { turn: 1 })
      session.append('step/start', { turn: 1, step: 1 })
      session.append('assistant/message', { turn: 1, step: 1, message: (await fixture()).message, stream: [] }, { surfaceOp: 'append' })
      session.append('step/end', { turn: 1, step: 1 })
      const f = { session }
      offloadRichSources(f.session, f.session.snapshotEvents(), 1)
      const restore = (tamper = false) => {
        const reader = sessionFormatCatalog.createRestore({ type: 'session', ...f.session.header, delegationDepth: 0 },
          { recovery: 'strict', validation: 'current' })
        for (const event of f.session.snapshotEvents()) {
          reader.decodeRow(tamper && event.type === 'rich-inline/source-offload'
            ? { ...event, data: { targets: event.data.targets.map(target => ({ ...target, sourceHash: '0'.repeat(64) })) } }
            : event)
        }
        return reader.finish()
      }
      expect(() => restore()).toThrow(/requires a message projection/)
      const owner = await ctx.plugin({ inject: ['sessions'], apply(owner: Context) {
        installRichSourceOffload(owner, 1, async () => [])
      } })
      expect(restore().events).toEqual(f.session.snapshotEvents())
      expect(() => restore(true)).toThrow(/source position, hash or block identity mismatch/)
      await owner.dispose()
      expect(() => restore()).toThrow(/requires a message projection/)
    } finally { await ctx.fiber.dispose() }
  })
  it('refuses duplicate authored keys during selection and durable replay', async () => {
    const f = await fixture()
    offloadRichSources(f.session, f.session.snapshotEvents(), 1)
    const duplicate = { ...f.event, data: { ...f.event.data, message: { ...f.message,
      content: [{ type: 'text' as const, text: f.text + '\n' + f.text }] } } }
    const session = await createUnpublishedSession(await fixtureContext(), {
      id: f.session.id, seed: [duplicate],
      projections: [richSourceProjection],
    })
    expect(offloadRichSources(session, session.snapshotEvents(), 1)).toBe(0)
    expect(() => session.append('rich-inline/source-offload', { targets: [f.declared()] })).toThrow(/duplicate authored/u)
  })
  it('refuses an existing cached Session after the owning interpreter is revoked', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(SessionStore)
      await ctx.plugin(MemorySessionDataService)
      const revoke = ctx.sessions.registerMessageProjection(richSourceProjection)
      const f = await fixture()
      const session = await createLiveSession(ctx, { id: f.session.id, seed: [f.event] })
      offloadRichSources(session, session.snapshotEvents(), 1)
      expect(session.deriveMessages()[0]).not.toEqual(f.message)
      await revoke()
      expect(() => session.deriveMessages()).toThrow(/interpreter|projection/u)
    } finally { await ctx.fiber.dispose() }
  })
  it('retains another projection on adjacent content and refuses conflicting changes', async () => {
    const f = await fixture()
    offloadRichSources(f.session, f.session.snapshotEvents(), 1)
    const target = f.declared()
    const prior = { ...f.message, content: [f.message.content[0]!, { type: 'text' as const, text: 'another projection' }] }
    const context = { nodes: [f.event.seq], events: [f.event], baseSeq: SessionLogOffset(0), messages: new Map([[f.event.seq, prior]]) }
    const event = { type: 'rich-inline/source-offload' as const, seq: SessionSeq(1), time: 0, data: { targets: [target] } }
    expect(richSourceProjection.project(event, context).get(f.event.seq)?.content[1]).toEqual(prior.content[1])
    const conflict = { ...prior, content: [{ type: 'text' as const, text: 'different' }, prior.content[1]!] }
    expect(() => richSourceProjection.project(event, { ...context, messages: new Map([[f.event.seq, conflict]]) }))
      .toThrow(/another projection/u)
  })
  it('preserves audit, message identity and adjacent content; replay reproduces shorter requests', async () => {
    const f = await fixture()
    const before = JSON.stringify(f.session.deriveMessages())
    expect(offloadRichSources(f.session, f.session.snapshotEvents(), 1)).toBe(1)
    const after = JSON.stringify(f.session.deriveMessages())
    expect(after.length).toBeLessThan(before.length)
    expect(after).not.toContain(code.html)
    expect(after).toContain('sourceRef')
    expect(after).toContain('before')
    expect(after).toContain('after')
    expect(f.session.deriveMessages()[0]?.id).toBe(f.message.id)
    expect(f.session.deriveMessages()[0]?.content[1]).toEqual(f.message.content[1])
    expect(JSON.stringify(f.session.snapshotEvents())).toContain(code.html)
    expect(offloadRichSources(f.session, f.session.snapshotEvents(), 1)).toBe(0)
    const replay = await createUnpublishedSession(await fixtureContext(), {
      id: f.session.id, seed: f.session.snapshotEvents(),
      projections: [richSourceProjection],
    })
    expect(replay.deriveMessages()).toEqual(f.session.deriveMessages())
    await expect(createUnpublishedSession(await fixtureContext(), {
      id: f.session.id, seed: f.session.snapshotEvents(),
    })).rejects.toThrow(/interpreter|projection/u)
  })
  it('reads exact bounded fragments before mount and refuses foreign references, fields and ranges', async () => {
    const f = await fixture()
    offloadRichSources(f.session, f.session.snapshotEvents(), 1)
    const request = { sourceRef: f.declared().sourceRef, field: 'html', offset: 2, length: 10 }
    const value = readRichSource(f.session.snapshotEvents(), request, 10)
    expect(value).toMatchObject({ text: code.html.slice(2, 12), nextOffset: 12, totalChars: code.html.length })
    expect(readRichSource(f.session.snapshotEvents(), { ...request, field: 'values', offset: 0 }, 10).text).toBe(JSON.stringify(code.values).slice(0, 10))
    expect(() => readRichSource([], request, 10)).toThrow(/not declared/u)
    expect(() => readRichSource([], request, 10)).toThrow(expect.objectContaining({ code: 'RICH_SOURCE_UNDECLARED' }))
    for (const invalid of [{ field: 'draft' }, { offset: -1 }, { offset: code.html.length + 1 }, { length: 11 }, { length: 0 }]) {
      expect(() => readRichSource(f.session.snapshotEvents(), { ...request, ...invalid }, 10)).toThrow()
    }
  })
  it.each(['sourceHash', 'start', 'partIndex', 'seq', 'sourceRef', 'blockId', 'renderRevision', 'dataRevision'] as const)(
    'refuses tampered %s without changing the original message', async (field) => {
      const f = await fixture()
      offloadRichSources(f.session, f.session.snapshotEvents(), 1)
      const original = f.declared()
      const bad = { ...original, [field]: typeof original[field] === 'number' ? Number(original[field]) + 1 : 'invalid' }
      const base = f.session.snapshotEvents().filter(event => event.type !== 'rich-inline/source-offload')
      const clean = await createUnpublishedSession(await fixtureContext(), {
        id: f.session.id, seed: base,
        projections: [richSourceProjection],
      })
      expect(() => clean.append('rich-inline/source-offload', { targets: [bad as RichSourceTarget] })).toThrow()
      expect(clean.deriveMessages()[0]).toEqual(f.message)
    },
  )
  it('refuses duplicate targets, interrupted or replay-state messages and respects the threshold', async () => {
    const f = await fixture()
    expect(offloadRichSources(f.session, f.session.snapshotEvents(), 10_000)).toBe(0)
    offloadRichSources(f.session, f.session.snapshotEvents(), 1)
    const target = f.declared()
    const clean = await createUnpublishedSession(await fixtureContext(), {
      id: f.session.id, seed: [f.event],
      projections: [richSourceProjection],
    })
    expect(() => clean.append('rich-inline/source-offload', { targets: [target, target] })).toThrow(/duplicate/u)
    for (const data of [{ ...f.event.data, interrupted: true as const },
      { ...f.event.data, message: createAssistantMessage({ content: f.message.content, source: { provider: 'fixed', model: 'fixed', replayState: {} } }) }]) {
      const session = await createUnpublishedSession(await fixtureContext(), {
        id: SessionId('ineligible'),
        projections: [richSourceProjection],
      })
      session.append('assistant/message', data, { surfaceOp: 'append' })
      expect(offloadRichSources(session, session.snapshotEvents(), 1)).toBe(0)
    }
  })
  it('keeps multiple complete fences independent and rejects absent surface nodes', async () => {
    const f = await fixture()
    const second = createAssistantMessage({ content: [{ type: 'text', text: f.text + '\n```rich-html\n' + JSON.stringify({ ...code, key: 'second' }) + '\n```' }],
      source: { provider: 'fixed', model: 'fixed' } })
    f.session.append('assistant/message', { turn: 1, step: 2, message: second, stream: [] }, { surfaceOp: 'append' })
    expect(offloadRichSources(f.session, f.session.snapshotEvents(), 1)).toBe(3)
    const target = f.declared()
    expect(() => richSourceProjection.project({ type: 'rich-inline/source-offload', seq: SessionSeq(5), time: 0, data: { targets: [target] } },
      { nodes: [], events: f.session.snapshotEvents(), baseSeq: SessionLogOffset(0), messages: new Map() })).toThrow(/absent/u)
  })
})
