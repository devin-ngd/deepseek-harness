/** Host-only state recovery over the RC1 Session data service. */
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { SessionId, SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { checkpointRowsOf, createLiveSession, MemorySessionDataService, restoreCheckpoint } from '@deepseek-ai/dsh-agent-loop-testkit'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'

async function harness() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  const session = await createLiveSession(ctx, { id: SessionId('host-recovery') })
  session.append('turn/start', { turn: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  return { ctx, session }
}

const count = {
  key: 'test/host-count', stateSchema: z.number(), stateVersion: 1,
  init: () => 0, apply: (n: number, event: SessionEvent) => event.type === 'turn/start' ? n + 1 : n,
}

describe('host projection recovery', () => {
  it('reads the settled prefix on late registration and follows one live append across reload', async () => {
    const { ctx, session } = await harness()
    const old = await ctx.sessionProjections.register(count)
    expect(old.stateOf(session)).toBe(1)
    await old.dispose()
    const next = await ctx.sessionProjections.register({ ...count, stateVersion: 2, init: () => 10 })
    expect(next.stateOf(session)).toBe(11)
    session.append('turn/start', { turn: 2 })
    expect(next.stateOf(session)).toBe(12)
    expect(checkpointRowsOf(ctx, session)[count.key]).toEqual({ ver: 2, seq: 2, val: 12 })
  })

  it('resumes at the valid row and folds incompatible or invalid rows from the beginning', async () => {
    const { ctx, session } = await harness()
    const apply = vi.fn(count.apply)
    await ctx.sessionProjections.register({ ...count, apply })
    const log = { header: session.header, events: session.snapshotEvents(), inheritedEventCount: session.inheritedEventCount, eventState: 'shared-frozen' as const }
    for (const [ver, val, calls] of [[1, 1, 1], [0, 4, 2], [1, 'invalid', 2]] as const) {
      apply.mockClear()
      const { checkpoint, snapshot } = restoreCheckpoint(ctx, { [count.key]: { ver, seq: SessionSeq(0), val } }, log)
      expect(checkpoint[count.key]).toEqual({ ver: 1, seq: 1, val: 1 })
      expect(snapshot.values).not.toHaveProperty(count.key)
      expect(apply).toHaveBeenCalledTimes(calls)
    }
  })

  it('stops the failed unit at its accepted prefix and continues other units after a live append', async () => {
    const { ctx, session } = await harness()
    const error = new Error('broken host fold')
    const good = await ctx.sessionProjections.register(count)
    const broken = await ctx.sessionProjections.register({
      ...count, key: 'test/host-failure',
      apply: (n: number, event: SessionEvent) => {
        if (event.type === 'turn/end') throw error
        return count.apply(n, event)
      },
    })
    expect(() => broken.stateOf(session)).toThrow(error)
    session.append('turn/start', { turn: 2 })
    expect(good.stateOf(session)).toBe(2)
    expect(() => broken.stateOf(session)).toThrow(error)
    expect(checkpointRowsOf(ctx, session)['test/host-failure']).toEqual({ ver: 1, seq: 0, val: 1 })
  })
})
