import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import { createUnpublishedSession, MemorySessionDataService, restoreCheckpoint, type CheckpointRows } from '@deepseek-ai/dsh-agent-loop-testkit'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { richTurnProjection } from '../src/host/turn-projection.ts'

describe('Rich Inline latest turn projection', () => {
  it('rebuilds incompatible and malformed checkpoints and advances their suffix', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    const handle = await ctx.sessionProjections.register(richTurnProjection)
    const original = await createUnpublishedSession(ctx, { id: SessionId('rich-turn-checkpoint-source') })
    original.append('turn/start', { turn: 0 })
    original.append('turn/start', null as never)
    original.append('turn/start', { turn: 3 })
    const events = original.snapshotEvents()
    try {
      const checkpoints: CheckpointRows[] = [
        {},
        { richInlineLatestTurn: { ver: 99, seq: SessionSeq(1), val: {} } },
        { richInlineLatestTurn: { ver: 1, seq: SessionSeq(1), val: { kind: 'invalid' } } },
        { richInlineLatestTurn: { ver: 1, seq: SessionSeq(0), val: { kind: 'turn', value: 0 } } },
      ]
      const results = checkpoints.map(checkpoint => restoreCheckpoint(ctx, checkpoint, {
        header: original.header, events, inheritedEventCount: original.inheritedEventCount, eventState: 'shared-frozen',
      }).checkpoint['richInlineLatestTurn']?.val)
      expect(results).toEqual(checkpoints.map(() => ({ kind: 'turn', value: 3 })))
    } finally {
      await handle.dispose()
      await ctx.fiber.dispose()
    }
  })
})
