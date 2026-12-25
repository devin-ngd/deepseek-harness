/** Exercise the Ability and ArkUI event handlers against an in-memory AppStorage and product. */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { productLayoutParser, productParseOptions } from '../scripts/product-layout-audit.mjs'

const ts = await productLayoutParser()
const tick = () => new Promise(resolve => setImmediate(resolve))
async function component(path, names) {
  const source = await readFile('harmony/entry/src/main/ets/' + path + '.ets', 'utf8')
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.ETS, productParseOptions)
  assert.equal(file.parseDiagnostics.length, 0)
  const owner = file.statements.find(node => ts.isStructDeclaration(node) || ts.isClassDeclaration(node) && node.name.text === 'EntryAbility')
  const methods = names.map(name => owner.members.find(node => node.name?.getText(file) === name).getText(file))
  const js = ts.transpileModule('class Subject {' + methods.join('\n') + '}', {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText
  const retry = name => Number(source.match(new RegExp('const ' + name + ': number = (\\d+)'))?.[1] ?? 0)
  return { source, create: (storage, lifecycle, push, resource, timer = setTimeout) => Function('AppStorage', 'NativeLifecycle', 'pushService', 'PAGE_BACKGROUND', 'SYSTEM_BAR_CONTENT', 'ConfigurationConstant', '$r', 'FOREGROUND_RETRY_LIMIT', 'FOREGROUND_RETRY_BASE_MS', 'FOREGROUND_RETRY_MAX_MS', 'setTimeout', js + '; return new Subject()')(storage, lifecycle, push, '#000', '#fff', { ColorMode: { COLOR_MODE_DARK: 0 } }, resource, retry('FOREGROUND_RETRY_LIMIT'), retry('FOREGROUND_RETRY_BASE_MS'), retry('FOREGROUND_RETRY_MAX_MS'), timer) }
}
const ability = await component('entryability/EntryAbility', ['receiveNotification', 'onNewWant', 'onCreate', 'onForeground', 'restoreNative', 'onBackground'])
const page = await component('pages/Index', ['openNotificationSession', 'notificationCurrent', 'openSession', 'run'])
const panel = await component('components/InteractionPanel', ['foregroundChanged', 'refresh', 'canDecide', 'noticeLabel', 'submit'])

test('a foreground alert shows its title inside the current window and a late background callback stays silent', async () => {
  const owner = await component('entryability/EntryAbility', ['onWindowStageCreate'])
  let foreground = true, handler
  const titles = []
  const entry = owner.create({ get: () => foreground }, undefined, {
    receiveMessage(type, ability, callback) { assert.equal(type, 'DEFAULT'); assert.equal(ability, entry); handler = callback },
  })
  entry.context = { getApplicationContext: () => ({ setColorMode() {} }) }
  entry.onWindowStageCreate({ getMainWindowSync: () => ({
    setWindowSystemBarProperties: async () => {},
    getUIContext: () => ({ getPromptAction: () => ({ showToast: ({ message }) => titles.push(message) }) }),
  }), loadContent() {} })
  const alert = { type: 'ALERT', data: JSON.stringify({ notification: { title: 'DSH 需要授权' } }) }
  handler(alert)
  foreground = false
  handler(alert)
  assert.deepEqual(titles, ['DSH 需要授权'])
})

function notificationFixture() {
  assert.match(page.source, /@StorageLink\('notificationSession'\) @Watch\('openNotificationSession'\)/)
  assert.match(page.source, /@Watch\('openNotificationSession'\) private busy/)
  const events = [], value = page.create()
  Object.assign(value, { view: { pairing: 'paired', connection: 'connected', connectionGeneration: 1, sessions: [] },
    notificationSession: '', page: 'sessions', rich: { foreground: async () => {}, setMount() {} },
    product: { select: async id => { events.push(id) } }, showPage: next => { value.page = next } })
  let busy = false
  Object.defineProperty(value, 'busy', { get: () => busy, set(next) { busy = next; value.openNotificationSession() } })
  const entry = ability.create({ setOrCreate(key, id) { value[key] = id; value.openNotificationSession() } })
  return { value, events, entry }
}

test('cold notification waits for pairing and connection, refreshes the catalogue once, then opens its session', async () => {
  const { value, events, entry } = notificationFixture()
  value.view.connection = 'connecting'
  value.product.refreshSessions = async () => { events.push('refresh'); value.view.sessions = [{ sessionId: 'A' }]; value.openNotificationSession() }
  entry.onCreate({ uri: 'dsh-attention://session/A' })
  assert.deepEqual(events, [])
  value.view.connection = 'connected'
  value.openNotificationSession()
  await tick()
  assert.deepEqual(events, ['refresh', 'A'])
  assert.equal(value.page, 'conversation')
  assert.equal(value.notificationSession, '')
})

test('new notification supersedes an in-flight refresh and an expired target is consumed once', async () => {
  const { value, events, entry } = notificationFixture(), gate = Promise.withResolvers()
  value.product.refreshSessions = async () => { events.push('refresh'); await gate.promise }
  entry.onNewWant({ uri: 'dsh-attention://session/A' })
  entry.onNewWant({ uri: 'dsh-attention://session/B' })
  value.view.sessions = [{ sessionId: 'A' }, { sessionId: 'B' }]
  gate.resolve()
  await tick()
  entry.onNewWant({ uri: 'dsh-attention://session/deleted' })
  await tick()
  assert.deepEqual(events, ['refresh', 'B', 'refresh'])
  assert.equal(value.notificationSession, '')
})

test('disconnect while closing the workspace retires the notification target', async () => {
  const { value, events, entry } = notificationFixture(), gate = Promise.withResolvers()
  Object.assign(value, { page: 'workspace', workspace: { close: () => gate.promise } })
  value.view.sessions = [{ sessionId: 'A' }]
  entry.onNewWant({ uri: 'dsh-attention://session/A' })
  value.view.connectionGeneration++
  gate.resolve()
  await tick()
  assert.deepEqual(events, [])
})

test('foreground immediately queries the pending interaction and discards the earlier response', async () => {
  assert.match(panel.source, /@StorageLink\('productInForeground'\) @Watch\('foregroundChanged'\)/)
  const value = panel.create(), calls = [], stale = Promise.withResolvers()
  Object.assign(value, { generation: 1, refreshSequence: 0, active: true, productInForeground: true, sessionId: 'A', items: [],
    send: async raw => { calls.push(JSON.parse(raw)); return calls.length === 1 ? stale.promise : JSON.stringify({ enabled: true, items: [{ id: 'current' }] }) } })
  const entry = ability.create({ setOrCreate(key, next) { value[key] = next; value.foregroundChanged() } },
    { background: async () => {}, foreground: async () => {} })
  try {
    const old = value.refresh(1)
    entry.onBackground()
    entry.onForeground()
    assert.deepEqual(calls, Array(2).fill({ method: 'interactions', sessionId: 'A' }))
    stale.resolve(JSON.stringify({ enabled: true, items: [{ id: 'old' }] }))
    await old
    await tick()
    assert.deepEqual(value.items, [{ id: 'current' }])
  } finally { entry.onBackground() }
})

test('a failed foreground restore is retried with a growing delay only while the page stays visible', async () => {
  let visible = true, attempts = 0, failures = 2
  const timers = [], logged = []
  const error = console.error
  console.error = message => logged.push(message)
  try {
    const entry = ability.create({ setOrCreate(key, next) { if (key === 'productInForeground') visible = next }, get: () => visible },
      { background: async () => {}, foreground: async () => { attempts++; if (failures-- > 0) throw new Error('keys locked') } }, undefined, undefined,
      (callback, delay) => timers.push({ callback, delay }))
    entry.onForeground(); await tick()
    assert.equal(attempts, 1); assert.deepEqual(timers.map(timer => timer.delay), [1000])
    timers.shift().callback(); await tick()
    assert.equal(attempts, 2); assert.deepEqual(timers.map(timer => timer.delay), [2000])
    timers.shift().callback(); await tick()
    assert.equal(attempts, 3); assert.deepEqual(timers, [])
    assert.deepEqual(logged, Array(2).fill('DSH_NATIVE_FOREGROUND_FAILED'))
    failures = 99; entry.onForeground(); await tick()
    visible = false; timers.shift().callback(); await tick()
    assert.equal(attempts, 4)
  } finally { console.error = error }
})

test('foreground restore stops retrying after the retry limit', async () => {
  let attempts = 0
  const timers = [], error = console.error
  console.error = () => {}
  try {
    const entry = ability.create({ setOrCreate() {}, get: () => true }, { background: async () => {}, foreground: async () => { attempts++; throw new Error('keys locked') } }, undefined, undefined,
      (callback, delay) => timers.push({ callback, delay }))
    entry.onForeground(); await tick()
    while (timers.length > 0) { timers.shift().callback(); await tick() }
    assert.equal(attempts, 6)
  } finally { console.error = error }
})

function interactionFixture(send) {
  const strings = new Map(interactionStrings.string.map(({ name, value }) => ['app.string.' + name, value]))
  const value = panel.create(undefined, undefined, undefined, key => strings.get(key))
  Object.assign(value, { generation: 1, refreshSequence: 0, active: true, productInForeground: true, sessionId: 'A', items: [], draft: [], saving: false, notice: '', send })
  const visibility = panel.source.match(/build\(\) \{\s*if \(([^\n]+)\) \{/)
  assert.ok(visibility)
  const visible = Function('return ' + visibility[1]).bind(value)
  assert.match(panel.source, /Text\(this\.saving \? [^\n]+ : this\.noticeLabel\(\)\)\.id\('product-interaction-status'\)/)
  return { value, visible }
}

const interactionStrings = JSON.parse(await readFile('harmony/entry/src/main/resources/base/element/string.json', 'utf8'))

test('withdrawn interaction clears cards and shows desktop consent guidance until the next enabled poll', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let enabled = true
  const { value, visible } = interactionFixture(async () => JSON.stringify({ enabled, items: [] }))
  await value.refresh(1)
  assert.equal(visible(), false)
  value.items = [{ id: 'cached' }]
  enabled = false
  t.mock.timers.tick(1500)
  await tick()
  assert.deepEqual(value.items, [])
  assert.equal(visible(), true)
  assert.equal(value.canDecide(), false)
  assert.match(value.noticeLabel(), /手机交互授权未开启.*\/feijian-device interaction-allow.*Allow/)
  enabled = true
  t.mock.timers.tick(1500)
  await tick()
  assert.equal(value.notice, '')
  assert.equal(visible(), false)
})

test('first empty poll failure is visible and retries, and later failures disable cached decisions until recovery', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const card = { id: 'current' }
  let fail = true, items = [], calls = 0
  const { value, visible } = interactionFixture(async () => {
    calls++
    if (fail) throw new Error('interaction transport unavailable')
    return JSON.stringify({ enabled: true, items })
  })
  await value.refresh(1)
  assert.deepEqual(value.items, [])
  assert.equal(visible(), true)
  assert.match(value.noticeLabel(), /暂时无法更新审批和提问.*自动重试.*\/feijian-device interaction-status/)
  fail = false
  t.mock.timers.tick(1500)
  await tick()
  assert.equal(value.notice, '')
  assert.equal(visible(), false)
  items = [card]
  t.mock.timers.tick(1500)
  await tick()
  fail = true
  t.mock.timers.tick(1500)
  await tick()
  assert.deepEqual(value.items, [card])
  assert.equal(value.canDecide(), false)
  await value.submit({ kind: 'approval', id: card.id, outcome: 'rejected' })
  assert.equal(calls, 4)
  fail = false
  t.mock.timers.tick(1500)
  await tick()
  assert.deepEqual(value.items, [card])
  assert.equal(value.notice, '')
  assert.equal(value.canDecide(), true)
})
