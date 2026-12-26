import test from 'node:test'
import assert from 'node:assert/strict'
import { cellularRelayReady, connection, socket } from '../.build/product-native.js'
import { connectionMarkers } from '../scripts/phase68-connection-lines.mjs'

for (const scenario of ['ready', 'stalled', 'wifi', 'vpn', 'proxy', 'multiple', 'dns', 'close']) {
  test('paired cellular TCP check: ' + scenario, async t => {
    const events = [], logs = []
    const target = { family: 1, address: '192.0.2.1' }
    t.mock.method(console, 'info', line => logs.push(line))
    t.mock.method(connection, 'getDefaultNet', async () => ({
      getAddressesByName: async host => {
        assert.equal(host, 'relay.example')
        if (scenario === 'dns') throw Error('unavailable')
        return scenario === 'multiple' ? [target, target] : [target]
      },
    }))
    t.mock.method(connection, 'getNetCapabilities', async () => ({
      bearerTypes: (() => {
        if (scenario === 'vpn') return [0, 4];
        return scenario === 'wifi' ? [1] : [0];
      })(),
    }))
    t.after(() => { delete connection.getDefaultHttpProxy })
    connection.getDefaultHttpProxy = async () => ({ host: scenario === 'proxy' ? 'proxy.example' : '' })
    t.mock.method(socket, 'constructTCPSocketInstance', () => ({
      bind: async () => { events.push('bind') },
      connect: async options => {
        events.push(options)
        if (scenario === 'stalled') throw Error('timeout')
      },
      close: async () => { events.push('close'); if (scenario === 'close') throw Error('release') },
    }))
    const result = cellularRelayReady('relay.example', 1000)
    if (scenario === 'close') await assert.rejects(result, /release/)
    else assert.equal(await result, scenario !== 'stalled')
    const active = ['ready', 'stalled', 'close'].includes(scenario)
    assert.deepEqual(events, active ? ['bind', { address: { ...target, port: 443 }, timeout: 1000 }, 'close'] : [])
    assert.deepEqual(connectionMarkers(logs.join('\n')).map(row => row.stage), (() => {
      if (active) return [scenario === 'stalled' ? 'tcp-unavailable' : 'tcp-ready'];
      return [];
    })())
  })
}
