import test from 'node:test'
import assert from 'node:assert/strict'
import { AutomaticConnection } from '../.build/automatic-connection.js'

function fixture() {
  const timers = new Set(), state = { paired: false, online: false, attempts: 0, stops: 0 }
  const port = { available: () => state.paired, connected: () => state.online, connect: async () => { state.attempts++; state.online = true }, disconnect: async () => { state.stops++; state.online = false }, failed: () => {} }
  const scheduler = { after: (_ms, fn) => { timers.add(fn); return () => timers.delete(fn) } }
  const owner = new AutomaticConnection(port, scheduler, 5000)
  return { state, port, owner, timers, tick: async () => { const next = [...timers]; timers.clear(); for (const fn of next) fn(); await new Promise(resolve => setImmediate(resolve)) } }
}

test('a live connection follows Wi-Fi to cellular and back without restarting the owner', async () => {
  const f = fixture()
  let key = 'wifi'
  f.port.networkKey = async () => key
  f.state.paired = true
  try {
    await f.owner.start()
    key = undefined
    await f.tick()
    assert.equal(f.state.stops, 0)
    for (const next of ['cellular', 'wifi']) {
      const attempts = f.state.attempts
      key = next
      await f.tick()
      assert.equal(f.state.online, false)
      assert.equal(f.state.stops, attempts)
      await f.tick()
      await f.tick()
      assert.equal(f.state.online, true)
      assert.equal(f.state.attempts, attempts + 1)
      assert.equal(f.timers.size, 1)
    }
  } finally { await f.owner.stop() }
})

test('a delayed network sample cannot reconnect a manually stopped phone', async () => {
  const f = fixture(), sample = Promise.withResolvers()
  f.state.paired = true
  f.port.networkKey = () => sample.promise
  const opening = f.owner.start()
  await new Promise(resolve => setImmediate(resolve))
  const stopped = f.owner.stop()
  sample.resolve('wifi')
  await Promise.all([opening, stopped])
  await f.tick()
  assert.equal(f.state.attempts, 0)
  assert.equal(f.timers.size, 0)
})

test('saved pairing connects on opening, reconnects after loss and respects manual disconnect', async () => {
  const f = fixture()
  try {
    await f.owner.start(); assert.equal(f.state.attempts, 0)
    f.state.paired = true; await f.tick(); assert.equal(f.state.attempts, 1)
    f.state.online = false; await f.tick(); assert.equal(f.state.attempts, 2)
    await f.owner.stop(); await f.tick(); assert.equal(f.state.attempts, 2); assert.equal(f.timers.size, 0)
  } finally { await f.owner.stop() }
})

test('disconnect during a pending connection waits for cancellation and leaves no late retry', async () => {
  const f = fixture(); let release
  f.state.paired = true
  f.port.connect = async () => { f.state.attempts++; await new Promise(resolve => { release = resolve }); f.state.online = true }
  f.port.disconnect = async () => { release?.(); f.state.stops++; f.state.online = false }
  const pending = f.owner.start(); await new Promise(resolve => setImmediate(resolve))
  await f.owner.stop(); await pending; await f.tick()
  assert.equal(f.state.attempts, 1); assert.equal(f.state.online, false); assert.equal(f.timers.size, 0)
})

test('a relay handover allows LAN retirement, backs off failures and immediately rechecks returning Wi-Fi', async t => {
  const f = fixture()
  let key = 'wifi', now = 1000
  t.mock.method(Date, 'now', () => now)
  f.port.networkKey = async () => key
  f.port.relayKey = 'relay'
  f.state.paired = true
  try {
    await f.owner.start()
    key = 'relay'
    await f.tick()
    assert.equal(f.state.online, false)
    now += 24999
    await f.tick()
    assert.equal(f.state.attempts, 1)
    f.port.connect = async () => { f.state.attempts++; throw Error('unavailable') }
    now++
    await f.tick()
    assert.equal(f.state.attempts, 2)
    now += 14999
    await f.tick()
    assert.equal(f.state.attempts, 2)
    now++
    await f.tick()
    assert.equal(f.state.attempts, 3)
    now += 16000
    await f.tick()
    assert.equal(f.state.attempts, 3)
    key = 'wifi'
    await f.tick()
    assert.equal(f.state.attempts, 4)
  } finally { await f.owner.stop() }
})

test('cellular retry spacing includes elapsed dial time and clears when Wi-Fi returns', async t => {
  const f = fixture()
  let now = 0, link = 'relay'
  t.mock.method(Date, 'now', () => now)
  f.port.networkKey = async () => link
  f.port.relayKey = 'relay'
  f.port.relayAttemptMs = 6000
  f.state.paired = true
  f.port.connect = async () => { f.state.attempts++; now += 3500; throw Error('timeout') }
  try {
    await assert.rejects(f.owner.start(), /timeout/)
    now += 2499
    await f.tick()
    assert.equal(f.state.attempts, 1)
    now++
    await f.tick()
    assert.equal(f.state.attempts, 2)
    for (let i = 0; i < 5; i++) {
      now += 2500
      await f.tick()
      assert.equal(f.state.attempts, i + 3)
    }
    link = 'wifi'
    await f.tick()
    assert.equal(f.state.attempts, 8)
  } finally { await f.owner.stop() }
})

test('a failed TCP check consumes no WSS attempt and a recovered cellular route dials on the next tick', async t => {
  const f = fixture()
  let now = 0, key = 'wifi', probes = 0
  t.mock.method(Date, 'now', () => now)
  f.state.paired = true
  Object.assign(f.port, { networkKey: async () => key, relayKey: 'relay', relayAttemptMs: 6000, relayReady: async () => ++probes > 1 })
  try {
    await f.owner.start()
    key = 'relay'
    await f.tick()
    now = 19999
    await f.tick()
    assert.equal(probes, 0)
    now++
    await f.tick()
    assert.equal(f.state.attempts, 1)
    now += 5000
    await f.tick()
    assert.equal(probes, 2)
    assert.equal(f.state.attempts, 2)
    assert.equal(f.state.online, true)
  } finally { await f.owner.stop() }
})

for (const change of ['wifi', 'stop']) test('a late cellular probe cannot dial after ' + change, async () => {
  const f = fixture(), gate = Promise.withResolvers()
  let key = 'relay'
  f.state.paired = true
  Object.assign(f.port, { networkKey: async () => key, relayKey: 'relay', relayReady: () => gate.promise })
  const start = f.owner.start()
  await new Promise(resolve => setImmediate(resolve))
  const stop = change === 'stop' ? f.owner.stop() : undefined
  key = change
  gate.resolve(true)
  await Promise.all([start, stop])
  assert.equal(f.state.attempts, 0)
  await f.tick()
  assert.equal(f.state.attempts, change === 'wifi' ? 1 : 0)
  await f.owner.stop()
})

test('negative probes cannot starve system WSS or bypass the spacing after a real handshake failure', async t => {
  const f = fixture()
  let now = 0, probes = 0
  t.mock.method(Date, 'now', () => now)
  f.state.paired = true
  Object.assign(f.port, { networkKey: async () => 'relay', relayKey: 'relay', relayAttemptMs: 6000,
    relayReady: async () => ++probes > 5, connect: async () => { f.state.attempts++; throw Error('503') } })
  try {
    await f.owner.start()
    for (let i = 0; i < 5; i++) await f.tick()
    assert.equal(f.state.attempts, 1)
    now = 5999
    await f.tick()
    assert.equal(probes, 5)
    now++
    await f.tick()
    assert.equal(f.state.attempts, 2)
  } finally { await f.owner.stop() }
})

test('a temporary TCP outage recovers without a new WSS deadline or parallel retries', async t => {
  let now = 0, key = 'wifi', online = true, next, authenticated
  const events = []
  t.mock.method(Date, 'now', () => now)
  const owner = new AutomaticConnection({
    available: () => true, connected: () => online, networkKey: async () => key,
    relayKey: 'relay', relayAttemptMs: 6000,
    disconnect: async () => { online = false },
    relayReady: async () => {
      events.push(['probe', now])
      if (now >= 6500) { now += 90; return true }
      now += 1000
      return false
    },
    connect: async () => { events.push(['WSS', now]); now += 950; authenticated = now; online = true },
    failed: () => { events.push(['failed', now]) },
  }, { after: (ms, callback) => {
    assert.equal(next, undefined)
    next = () => { now += ms; next = undefined; callback() }
    return () => { next = undefined }
  } }, 1000)
  try {
    await owner.start()
    key = 'relay'
    for (let i = 0; i < 7; i++) {
      next()
      await new Promise(resolve => setImmediate(resolve))
    }
    assert.deepEqual(events, [['probe', 5000], ['probe', 7000], ['WSS', 7090]])
    assert.equal(authenticated, 8040)
    assert.equal(now, 9040)
    assert.equal(online, true)
  } finally { await owner.stop() }
  assert.equal(next, undefined)
})
