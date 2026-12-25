/** Product native route selection through isolated NetworkKit and HUKS substitutes. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { hasDeviceMeshRoute, isIpv4InSubnet } from '../src/device-lan-address.ts'
import { lanDiscoveryMessage, lanDiscoveryScope } from '../src/device-lan-discovery.ts'
import { NativePairedConnectionOwner, NativePairedPolicy, NativeReverseLan, connection, network, resetProductSdk, selectNativePublishedEndpoint, socket, state } from '../.build/product-native.js'

const config = JSON.parse(await readFile(new URL('../product.config.json', import.meta.url), 'utf8'))
const desktop = '192.168.1.105', tailnet = '100.91.44.10', port = 17847
const { BEARER_WIFI, BEARER_VPN } = connection.NetBearType
const link = (address, prefixLength) => ({ address: { address, family: 1 }, prefixLength })
const route = (address, prefixLength, isExcludedRoute = false) => ({ destination: link(address, prefixLength), isExcludedRoute })
const wifi = (address, prefixLength) => ({ bearer: BEARER_WIFI, linkAddresses: [link(address, prefixLength)], routes: [] })
const vpn = (address, routes) => ({ bearer: BEARER_VPN, linkAddresses: [link(address, 32)], routes })
const mesh = vpn('100.99.9.8', [route('100.64.0.0', 10)])
const proxy = vpn('172.17.1.1', [route('0.0.0.0', 0)])

for (const [name, published, upgrade, direct] of [
  ['reachable', { wlan: '10.1.2.3', port }, true, true],
  ['refused', { wlan: '10.1.2.3', port }, false, false],
  ['different port', { wlan: '10.1.2.3', port: port + 1 }, true, false],
  ['no verified publication', null, true, false],
]) {
  test('paired Wi-Fi across subnets with ' + name, async t => {
    resetProductSdk()
    const authority = {}, dials = []
    state.aliases.add('fixture-original')
    t.mock.method(connection, 'getAllNets', async () => [{ netId: 0, bindSocket: async () => {} }])
    t.mock.method(connection, 'getNetCapabilities', async () => ({ bearerTypes: [BEARER_WIFI] }))
    t.mock.method(connection, 'getConnectionProperties', async () => wifi('10.1.4.8', 22))
    t.mock.method(socket, 'constructUDPSocketInstance', () => ({
      bind: async () => {}, setExtraOptions: async () => {}, on() {},
      send: async () => { throw new Error('broadcast unavailable') }, close: async () => {},
    }))
    network.factory = () => {
      const events = new Map()
      return {
        on: (name, fn) => events.set(name, fn),
        connect: async url => {
          dials.push(url)
          if (!upgrade && url.startsWith('ws:')) return false
          events.get('open')()
          return true
        },
        close: async () => true,
      }
    }
    const owner = new NativePairedConnectionOwner(authority,
      new NativePairedPolicy('relay.example', 'fixture-route', 'fixture-original', 2, 26, 65536, config.maxTotalSendBytes, config.relay))
    t.mock.method(owner, 'lookupEndpoints', async () => published)
    try {
      const path = await owner.acquireLanPortsNative(authority, 'desktop', undefined, port, 1500,
        undefined, true, undefined, { epoch: 1, expiresAt: Date.now() + 60000 })
      assert.equal(path.direct, direct)
      const expected = published?.port === port ? ['ws://10.1.2.3:17847/harmony/lan/v1'] : []
      if (direct) await path.ports.lan.open(new AbortController().signal)
      else {
        await owner.openDeviceControlNative(authority)
        expected.push('wss://relay.example/harmony/relay/control/v1')
      }
      assert.deepEqual(dials, expected)
    } finally {
      await owner.closeNative(authority)
    }
  })
}

for (const scenario of [
  { wifi: true, mesh: true, forward: true, reverse: true, result: 'lan', attempts: ['discovery', 'forward'] },
  { wifi: true, mesh: false, forward: false, reverse: true, result: 'lan-reverse', attempts: ['discovery', 'forward', 'reverse'] },
  { wifi: true, mesh: true, forward: false, reverse: false, result: 'tailnet', attempts: ['discovery', 'forward', 'reverse', 'tailnet'] },
  { wifi: false, mesh: true, forward: false, reverse: true, result: 'tailnet', attempts: ['tailnet'] },
]) {
  test('published routes choose ' + scenario.result + ' after ' + scenario.attempts.join(', '), async () => {
    const attempts = []
    const result = await selectNativePublishedEndpoint({
      wifi: scenario.wifi, mesh: scenario.mesh, discoveryPort: port, onWifiSubnet: () => true,
      discover: async () => { attempts.push('discovery'); return undefined },
      lookup: async () => ({ wlan: desktop, tailnet, port }),
      reverse: async () => { attempts.push('reverse'); return scenario.reverse },
      meshCanReach: async address => address === tailnet,
      dial: async address => {
        if (address === tailnet) { attempts.push('tailnet'); return true }
        assert.equal(address, desktop)
        attempts.push('forward')
        return scenario.forward
      },
    })
    assert.equal(result, scenario.result)
    assert.deepEqual(attempts, scenario.attempts)
  })
}

for (const wifi of [true, false]) {
  test('one connection survives a transient Tailnet dial on ' + (wifi ? 'off-subnet Wi-Fi' : 'cellular'), async () => {
    const attempts = []
    const path = await selectNativePublishedEndpoint({
      wifi, mesh: true, discoveryPort: port, onWifiSubnet: () => false,
      discover: async () => undefined,
      lookup: async () => ({ wlan: desktop, tailnet, port }),
      reverse: async () => { assert.fail('unexpected reverse connection') },
      meshCanReach: async address => address === tailnet,
      dial: async address => { attempts.push(address); return attempts.length === 2 },
    })
    assert.equal(path, 'tailnet')
    assert.deepEqual(attempts, [tailnet, tailnet])
  })
}

test('cancelled native reverse attempt waits for listener release before returning', async t => {
  const publication = Promise.withResolvers(), closing = Promise.withResolvers(), released = Promise.withResolvers()
  const lifetime = new AbortController()
  t.mock.method(socket, 'constructTCPSocketServerInstance', () => ({
    on() {},
    async listen(address) { assert.deepEqual(address, { address: '10.0.35.148', port, family: 1 }) },
    async close() { closing.resolve(); await released.promise },
  }))
  const owner = new NativeReverseLan({ address: '10.0.35.148', port, nonce: 'A'.repeat(43) }, 8192, 32768, 65536)
  const opening = owner.open(lifetime.signal, 3000, async (_offer, signal) => {
    await new Promise(resolve => {
      signal.addEventListener('abort', resolve, { once: true })
      publication.resolve()
    })
  })
  try {
    await publication.promise
    lifetime.abort()
    await closing.promise
    let returned = false
    void opening.then(() => { returned = true })
    await Promise.resolve()
    assert.equal(returned, false)
    released.resolve()
    assert.equal(await opening, undefined)
  } finally {
    lifetime.abort()
    released.resolve()
    await owner.close()
  }
})

test('same SSID does not make addresses from different IPv4 prefixes local', () => {
  assert.equal(isIpv4InSubnet(desktop, '10.0.34.8', 22), false)
  assert.equal(isIpv4InSubnet(desktop, '192.168.1.80', 24), true)
  assert.equal(isIpv4InSubnet(desktop, '192.168.1.80', 33), false)
  assert.equal(hasDeviceMeshRoute(tailnet, ['100.99.9.8'], [
    { address: '100.64.0.0', prefixLength: 10, excluded: false },
    { address: tailnet, prefixLength: 32, excluded: true },
  ]), false)
})

for (const [name, links, broadcast, target, discovered, fault] of [
  ['unreachable Wi-Fi peer', [wifi('192.168.1.80', 24)], '192.168.1.255', undefined, false, 'refused'],
  ['late Wi-Fi upgrade after the deadline', [wifi('192.168.1.80', 24)], '192.168.1.255', undefined, false, 'late'],
  ['cellular without a Mesh route', [{ bearer: connection.NetBearType.BEARER_CELLULAR }], undefined, undefined],
  ['cellular default with a secondary Wi-Fi link', [{ bearer: connection.NetBearType.BEARER_CELLULAR }, wifi('192.168.1.80', 24)], undefined, undefined],
  ['different WLAN subnet and unrelated VPN', [wifi('10.0.34.8', 22), proxy], '10.0.35.255', undefined],
  ['matching WLAN with Mesh also available', [wifi('192.168.1.80', 24), mesh], '192.168.1.255', desktop],
  ['a fresh reply replaces a stale WLAN hint and rejects an off-subnet reply', [wifi('192.168.1.80', 24), mesh], '192.168.1.255', '192.168.1.106', true],
  ['different WLAN subnet with a Mesh route', [wifi('10.0.34.8', 22), mesh], '10.0.35.255', undefined],
  ['cellular with a Mesh route', [mesh], undefined, undefined],
]) {
  test(name, async t => {
    resetProductSdk()
    const broadcasts = [], dials = [], selected = []
    let receive
    t.mock.method(connection, 'getAllNets', async () => links.map((_, netId) => ({
      netId,
      bindSocket: async () => assert.equal(links[netId].bearer, BEARER_WIFI),
    })))
    t.mock.method(connection, 'getNetCapabilities', async ({ netId }) => ({ bearerTypes: [links[netId].bearer] }))
    t.mock.method(connection, 'getConnectionProperties', async ({ netId }) => links[netId])
    t.mock.method(socket, 'constructUDPSocketInstance', () => ({
      bind: async options => assert.equal(options.address, links.find(link => link.bearer === BEARER_WIFI).linkAddresses[0].address.address),
      setExtraOptions: async options => assert.equal(options.broadcast, true),
      on: (event, callback) => { if (event === 'message') receive = callback },
      send: async ({ data, address }) => {
        broadcasts.push(address.address)
        if (!discovered) throw new Error('fixture discovery not delivered')
        const digest = async value => createHash('sha256').update(value).digest('base64url')
        const reply = await lanDiscoveryMessage(lanDiscoveryScope('fixture-route', 'desktop'), data.split(' ')[2], 'r', digest)
        const message = new TextEncoder().encode(reply).buffer
        receive({ message, remoteInfo: { family: 'IPv4', address: '10.0.34.8', port } })
        receive({ message, remoteInfo: { family: 'IPv4', address: target, port } })
      },
      close: async () => {},
    }))
    let late, closes = 0
    network.factory = () => {
      const events = new Map()
      return {
        on: (name, fn) => events.set(name, fn),
        connect: async url => {
          dials.push(url)
          if (url.startsWith('ws:') && fault === 'refused') return false
          if (url.startsWith('ws:') && fault === 'late') return new Promise(resolve => {
            late = () => { events.get('open')(); resolve(true) }
          })
          events.get('open')()
          return true
        },
        close: async () => { closes++; return true },
      }
    }
    const authority = {}
    state.aliases.add('fixture-original')
    const owner = new NativePairedConnectionOwner(authority,
      new NativePairedPolicy('relay.example', 'fixture-route', 'fixture-original', 2, 26, 65536, config.maxTotalSendBytes, config.relay))
    try {
      const path = await owner.acquireLanPortsNative(authority, 'desktop', desktop, port, fault === 'late' ? 75 : 1500,
        undefined, true, address => selected.push(address))
      assert.equal(path.direct, target !== undefined)
      if (target === undefined) {
        assert.ok('control' in path.ports)
        assert.deepEqual(dials, fault ? ['ws://' + desktop + ':' + port + '/harmony/lan/v1'] : [])
        if (fault === 'late') {
          assert.equal(typeof late, 'function')
          assert.ok(closes >= 1)
          late()
          await new Promise(resolve => setImmediate(resolve))
        }
        await owner.openDeviceControlNative(authority)
        assert.equal(dials.at(-1), 'wss://relay.example/harmony/relay/control/v1')
        assert.deepEqual(selected, [])
      } else {
        await path.ports.lan.open(new AbortController().signal)
        assert.deepEqual(dials, ['ws://' + target + ':' + port + '/harmony/lan/v1'])
        assert.deepEqual(selected, [target])
      }
      assert.deepEqual(broadcasts, broadcast === undefined ? [] : [broadcast])
    } finally {
      await owner.closeNative(authority)
    }
  })
}

test('a stalled published Wi-Fi upgrade leaves time to accept a reverse connection', async t => {
  resetProductSdk()
  const authority = {}
  state.aliases.add('fixture-original')
  t.mock.method(connection, 'getAllNets', async () => [{ netId: 0, bindSocket: async () => {} }])
  t.mock.method(connection, 'getNetCapabilities', async () => ({ bearerTypes: [BEARER_WIFI] }))
  t.mock.method(connection, 'getConnectionProperties', async () => wifi('10.1.4.8', 22))
  t.mock.method(socket, 'constructUDPSocketInstance', () => ({
    bind: async () => {}, setExtraOptions: async () => {}, on() {},
    send: async () => { throw new Error('broadcast unavailable') }, close: async () => {},
  }))
  const order = []
  network.factory = () => ({
    on() {}, connect: async () => { order.push('dial'); return true },
    close: async () => { order.push('close'); return true },
  })
  const owner = new NativePairedConnectionOwner(authority,
    new NativePairedPolicy('relay.example', 'fixture-route', 'fixture-original', 2, 26, 65536, config.maxTotalSendBytes, config.relay))
  t.mock.method(owner, 'lookupEndpoints', async () => ({wlan: desktop, port}))
  t.mock.method(NativeReverseLan.prototype, 'open', async () => { order.push('reverse'); return {} })
  try {
    const path = await owner.acquireLanPortsNative(authority, 'desktop', undefined, port, 900,
      undefined, true, undefined, {epoch: 1, expiresAt: Date.now() + 60000})
    assert.equal(path.direct, true)
    assert.deepEqual(order, ['dial', 'close', 'reverse'])
  } finally { await owner.closeNative(authority) }
})

for (const available of ['forward', 'reverse', 'offline', 'changed-network']) {
  test('desktop listener becomes available during the same Wi-Fi probe: ' + available, async () => {
    let lookups = 0, forwards = 0, offers = 0, waits = 0
    const route = selectNativePublishedEndpoint({
      wifi: true, mesh: false, discoveryPort: port, onWifiSubnet: () => false,
      discover: async () => undefined,
      lookup: async () => { lookups++; return { wlan: desktop, port } },
      meshCanReach: async () => false,
      dial: async address => { assert.equal(address, desktop); return ++forwards === 2 && available === 'forward' },
      reverse: async () => ++offers === 2 && available === 'reverse',
      waitForListener: async () => { waits++; return available !== 'changed-network' },
    })
    if (available === 'forward' || available === 'reverse') assert.equal(await route, available === 'forward' ? 'lan' : 'lan-reverse')
    else await assert.rejects(route)
    assert.equal(lookups, 1)
    assert.equal(waits, 1)
    assert.equal(forwards, available === 'changed-network' ? 1 : 2)
    assert.equal(offers, available === 'forward' || available === 'changed-network' ? 1 : 2)
  })
}
for (const outcome of ['ready', 'timeout', 'cancelled']) {
  test('the Wi-Fi readiness probe closes its TCP socket on ' + outcome, async t => {
    resetProductSdk()
    const authority = {}, order = [], signal = new AbortController()
    const link = {address: '10.1.4.8', network: {bindSocket: async s => {
      assert.equal(s, probe)
      order.push('network')
      if (outcome === 'cancelled') signal.abort()
    }}}
    const probe = {
      bind: async local => { assert.equal(local.address, link.address); order.push('bind') },
      connect: async options => {
        assert.deepEqual(options, {address: {address: desktop, family: 1, port}, timeout: 1350})
        order.push('connect')
        if (outcome === 'timeout') throw Error('timeout')
      },
      close: async () => { order.push('close') },
    }
    t.mock.method(socket, 'constructTCPSocketInstance', () => probe)
    const owner = new NativePairedConnectionOwner(authority,
      new NativePairedPolicy('relay.example', 'fixture-route', 'fixture-original', 2, 26, 65536, config.maxTotalSendBytes, config.relay))
    try {
      assert.equal(await owner.listenerReady(link, desktop, port, signal.signal, 1350), outcome === 'ready')
      assert.deepEqual(order, outcome === 'cancelled' ? ['bind', 'network', 'close'] : ['bind', 'network', 'connect', 'close'])
    } finally { await owner.closeNative(authority) }
  })
}
