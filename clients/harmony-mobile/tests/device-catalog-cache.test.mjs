/** Catalogue polls reuse the retained directory when the desktop reports its hash unchanged. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { DeviceCatalogCache } from '../.build/device-catalog-cache.js'
import { TransportError } from '../.build/wire.js'

const desktopId = 'desktop-a'
const row = (sessionId, title = sessionId) => ({ profileId: 'desktop', sessionId, title, projectId: null, updatedAt: 1, running: false, pinned: false, archived: false, blank: false })
const hashOf = value => createHash('sha256').update(JSON.stringify(value)).digest('base64url')
const full = (sessions, projects = []) => ({ desktopId, profileId: 'desktop', sessions, projects, catalogHash: hashOf([sessions, projects]), reused: false })
const reused = (catalogHash, id = desktopId) => ({ desktopId: id, profileId: 'desktop', catalogHash, reused: true })
const legacy = (sessions, projects = []) => ({ desktopId, profileId: 'desktop', sessions, projects })
function desktop(replies) {
  const requests = []
  const call = async request => {
    requests.push(request)
    const next = replies.shift()
    if (next === undefined) throw new Error('unexpected catalogue request')
    if (next instanceof Error) throw next
    return next
  }
  return { requests, call }
}

test('an unchanged directory is reused by hash and a changed one replaces it', async () => {
  const first = full([row('a')]), second = full([row('a'), row('b')])
  const cache = new DeviceCatalogCache(), remote = desktop([first, reused(first.catalogHash), second])
  const read = cache.reader(desktopId, remote.call)
  const opened = await read()
  assert.equal(opened.changed, true)
  assert.deepEqual(opened.directory.sessions.map(item => item.sessionId), ['a'])
  const quiet = await read()
  assert.equal(quiet.changed, false)
  assert.equal(quiet.directory, opened.directory)
  const changed = await read()
  assert.equal(changed.changed, true)
  assert.deepEqual(changed.directory.sessions.map(item => item.sessionId), ['a', 'b'])
  assert.deepEqual(remote.requests, [
    { method: 'metadata', argument: null, catalogHash: null },
    { method: 'metadata', argument: null, catalogHash: first.catalogHash },
    { method: 'metadata', argument: null, catalogHash: first.catalogHash },
  ])
})

test('the retained hash is offered again on the next connection until cleared', async () => {
  const first = full([row('a')])
  const cache = new DeviceCatalogCache()
  await cache.reader(desktopId, desktop([first]).call)()
  const reconnect = desktop([reused(first.catalogHash)])
  assert.equal((await cache.reader(desktopId, reconnect.call)()).changed, false)
  assert.equal(reconnect.requests[0].catalogHash, first.catalogHash)
  cache.clear()
  const after = desktop([first])
  assert.equal((await cache.reader(desktopId, after.call)()).changed, true)
  assert.equal(after.requests[0].catalogHash, null)
})

test('a desktop that predates directory reuse is read with plain requests for the rest of the connection', async () => {
  const cache = new DeviceCatalogCache(), sessions = [row('a')]
  const old = desktop([new TransportError('unknown-outcome'), legacy(sessions), legacy(sessions), legacy([row('a', 'renamed')])])
  const read = cache.reader(desktopId, old.call)
  assert.equal((await read()).changed, true)
  assert.equal((await read()).changed, false)
  assert.equal((await read()).changed, true)
  assert.deepEqual(old.requests, [
    { method: 'metadata', argument: null, catalogHash: null },
    { method: 'metadata', argument: null },
    { method: 'metadata', argument: null },
    { method: 'metadata', argument: null },
  ])
  const upgraded = desktop([full(sessions)])
  await cache.reader(desktopId, upgraded.call)()
  assert.deepEqual(upgraded.requests, [{ method: 'metadata', argument: null, catalogHash: null }])
})

test('only an unknown outcome on the first offer falls back to a plain request', async () => {
  const first = full([row('a')])
  const timedOut = desktop([new TransportError('timeout'), first])
  const read = new DeviceCatalogCache().reader(desktopId, timedOut.call)
  await assert.rejects(read(), error => error instanceof TransportError && error.code === 'timeout')
  await read()
  assert.deepEqual(timedOut.requests.map(request => 'catalogHash' in request), [true, true])
  const accepted = desktop([first, new TransportError('unknown-outcome')])
  const current = new DeviceCatalogCache().reader(desktopId, accepted.call)
  await current()
  await assert.rejects(current(), error => error instanceof TransportError && error.code === 'unknown-outcome')
  assert.equal(accepted.requests.length, 2)
})

test('a reuse answer must name the offered hash of the same desktop', async () => {
  const first = full([row('a')]), other = full([row('b')])
  await assert.rejects(new DeviceCatalogCache().reader(desktopId, desktop([reused(first.catalogHash)]).call)(), /device catalogue reuse denied/)
  const stale = new DeviceCatalogCache(), read = stale.reader(desktopId, desktop([first, reused(other.catalogHash)]).call)
  await read()
  await assert.rejects(read(), /device catalogue reuse denied/)
  const foreign = new DeviceCatalogCache(), next = foreign.reader(desktopId, desktop([first, reused(first.catalogHash, 'desktop-b')]).call)
  await next()
  await assert.rejects(next(), /device catalogue identity denied/)
  await assert.rejects(new DeviceCatalogCache().reader(desktopId, desktop([{ ...first, desktopId: 'desktop-b' }]).call)(), /device catalogue identity denied/)
})
