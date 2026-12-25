/** Actual ETS socket callback handling with a NetworkKit substitute; no real connection or grant. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { NativeRelaySocket, NativeRelayPolicy, network, resetProductSdk } from '../.build/product-native.js'
import { connectionMarkers } from '../scripts/phase68-connection-lines.mjs'
for(const status of ['403','503'])for(const callbackStyle of ['direct','async'])test('HTTP '+status+' refusal occurs before E2E frames: '+callbackStyle,async()=>{
  resetProductSdk();const callbacks=new Map(),lines=[],info=console.info;let closes=0,frames=0
  console.info=value=>lines.push(value);network.factory=()=>({on:(name,callback)=>callbacks.set(name,callback),connect:async()=>true,send:async()=>true,close:async()=>{closes++;return true}})
  const authority={},socket=new NativeRelaySocket(new NativeRelayPolicy(authority,'relay.fixture.example',26,10000,4096,8192))
  try{await socket.connectNative(authority,'fixed-room-123456','phone','2'.repeat(64),()=>{frames++},()=>{});const failure={code:200,data:status,message:'private network message'};callbacks.get('error')(...(callbackStyle==='direct'?[failure]:[undefined,failure]));await socket.closeNative(authority);assert.equal(frames,0);assert.equal(closes,0);assert.deepEqual(connectionMarkers(lines.join('\n')).at(-1),{role:'phone',plane:'data',stage:'socket-error',code:200,httpStatus:Number(status)});assert.equal(lines.join().includes('private network'),false);callbacks.get('open')();await socket.closeNative(authority);assert.equal(closes,1)}finally{await socket.closeNative(authority);console.info=info}
})
for (const plane of ['control', 'data']) {
  test(plane + ' stalled upgrade expires early while an open socket retains its authentication deadline', async t => {
    resetProductSdk()
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const callbacks = new Map(), authority = {}, lines = []
    t.mock.method(console, 'info', line => lines.push(line))
    let closes = 0
    network.factory = () => ({
      on: (name, callback) => callbacks.set(name, callback),
      connect: async () => true,
      close: async () => { closes++; return true },
    })
    const policy = new NativeRelayPolicy(authority, 'relay.fixture.example', 26, 10000, 4096, 8192, 2500)
    const open = socket => plane === 'control'
      ? socket.connectControlNative(authority, 'fixed-pair', 'phone', () => {}, () => {})
      : socket.connectNative(authority, 'fixed-room-123456', 'phone', '2'.repeat(64), () => {}, () => {})
    const stalled = new NativeRelaySocket(policy)
    const failure = assert.rejects(open(stalled), /connection failed|connection closed/)
    await new Promise(resolve => setImmediate(resolve))
    t.mock.timers.tick(2499)
    assert.equal(closes, 0)
    t.mock.timers.tick(1)
    await failure
    assert.equal(closes, 1)
    assert.ok(connectionMarkers(lines.join('\n')).some(row => row.plane === plane && row.stage === 'upgrade-deadline'))
    const active = new NativeRelaySocket(policy)
    const opening = open(active)
    callbacks.get('open')()
    await opening
    t.mock.timers.tick(9999)
    assert.equal(closes, 1)
    t.mock.timers.tick(1)
    await active.closeNative(authority)
    assert.equal(closes, 2)
  })
}
for (const mode of ['silent', 'received', 'confirmed', 'unconfirmed']) {
  test('relay first frame and delayed SDK close: ' + mode, async t => {
    resetProductSdk()
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const callbacks = new Map(), authority = {}
    let closes = 0
    network.factory = () => ({
      on: (name, callback) => callbacks.set(name, callback),
      connect: async () => true,
      close: async () => {
        closes++
        if (mode.endsWith('confirmed')) throw Object.assign(new Error('pending'), {code: 2302999})
        return true
      },
    })
    const socket = new NativeRelaySocket(new NativeRelayPolicy(authority, 'relay.fixture.example', 26, 10000, 4096, 8192, 2000, 1700))
    const opening = socket.connectControlNative(authority, 'fixed-pair', 'phone', () => {}, () => {})
    callbacks.get('open')()
    await opening
    if (mode === 'received') callbacks.get('message')(undefined, 'frame')
    t.mock.timers.tick(1699)
    assert.equal(closes, 0)
    t.mock.timers.tick(1)
    assert.equal(closes, mode === 'received' ? 0 : 1)
    await new Promise(resolve => setImmediate(resolve))
    if (mode === 'confirmed') callbacks.get('close')()
    if (mode === 'unconfirmed') {
      t.mock.timers.tick(3000)
      await assert.rejects(socket.closeNative(authority), /cleanup failed/)
    } else await socket.closeNative(authority)
  })
}
