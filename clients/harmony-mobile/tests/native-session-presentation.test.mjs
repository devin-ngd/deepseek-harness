/** Native device chat presentation excludes model-context messages while retaining canonical semantic history. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
const require = createRequire(new URL('../../../package.json', import.meta.url)), ts = require('typescript')
const source = await readFile(new URL('../src/native-device-product.ts', import.meta.url), 'utf8')
const file = ts.createSourceFile('native-device-product.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
const owner = file.statements.find(node => ts.isClassDeclaration(node) && node.name.text === 'NativeDeviceProductFacade')
const method = owner.members.find(node => node.name?.getText(file) === 'sessionView').getText(file)
const rows = await readFile(new URL('../src/native-chat-presentation.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(rows + '\nexport class Presentation { ' + method + ' }', { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText
const { Presentation } = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'))
Presentation.prototype.policy = { pagedHistory: true }

test('native chat displays user and assistant text without presenting model context as an assistant reply', () => {
  const messages = [
    { id: 'human', role: 'user', parts: [{ kind: 'text', text: 'Hello' }], rich: [] },
    { id: 'context', role: 'context', parts: [{ kind: 'text', text: 'context '.repeat(5000) }], rich: [] },
    { id: 'assistant', role: 'assistant', parts: [{ kind: 'text', text: 'Reply' }], rich: [] },
  ]
  const view = { transcript: { task: 'completed', readOnly: false, messages, liveText: '' }, rich: null, error: '' }
  const native = JSON.parse(Presentation.prototype.sessionView(view))
  assert.deepEqual(native.messages.map(message => message.id), ['human', 'assistant'])
  assert.deepEqual(native.messages.map(message => message.text), ['Hello', 'Reply'])
  assert.equal(messages.length, 3)
  assert.equal(native.readOnly, false)
})

test('the active turn exposes process text and publishes the rich or plain result on settlement', () => {
  const messages = [
    { id: 'started', seq: 10, role: 'assistant', turn: 7, parts: [{ kind: 'text', text: 'Collecting data' }, { kind: 'tool-call' }], rich: [] },
    { id: 'report', seq: 11, role: 'assistant', turn: 7, parts: [{ kind: 'reasoning', text: 'Checking the entries' }], rich: [{ fallback: 'Briefing fallback' }] },
    { id: 'prompt', seq: 14, role: 'user', parts: [{ kind: 'text', text: 'Next task' }], rich: [] },
    { id: 'plain', seq: 15, role: 'assistant', turn: 8, parts: [{ kind: 'reasoning', text: 'Checking the result' }, { kind: 'text', text: 'Final plain result' }], rich: [] },
  ]
  const view = { transcript: { task: 'completed', readOnly: false, messages, liveText: '' }, rich: null, error: '' }
  const presentation = new Presentation()
  const rows = JSON.parse(presentation.sessionView(view)).messages
  assert.deepEqual(rows, [
    { id: 'report', seq: 10, role: 'assistant', text: 'Briefing fallback', processKey: 'turn-7', processText: 'Collecting data\n\nChecking the entries' },
    { id: 'prompt', seq: 14, role: 'user', text: 'Next task' },
    { id: 'plain', seq: 15, role: 'assistant', text: 'Final plain result', processKey: 'turn-8', processText: 'Checking the result' },
  ])
  const rich = { snapshot: { scope: { messageId: 'report' } } }
  const firstRunning = JSON.parse(presentation.sessionView({ ...view, rich, transcript: { ...view.transcript, sessionId: 'briefing', messages: messages.slice(0, 2), activeTurn: 7, turnStartSeq: 9 } }))
  assert.deepEqual(firstRunning.messages, [{ ...rows[0], text: '', processActive: true }])
  const secondRunning = JSON.parse(presentation.sessionView({ ...view, rich, transcript: { ...view.transcript, sessionId: 'briefing', activeTurn: 8, turnStartSeq: 13, liveText: 'Still working' } }))
  assert.deepEqual(secondRunning.messages, [
    { ...rows[0], text: '', richMounted: true },
    rows[1],
    { ...rows[2], text: '', processActive: true, processText: 'Checking the result\n\nFinal plain result' },
  ])
  assert.equal(secondRunning.liveText, 'Still working')
  assert.equal(secondRunning.turnStartSeq, 13)
  assert.equal(secondRunning.activeTurn, 8)
  assert.equal(messages[0].parts[0].text, 'Collecting data')

  const toolsOnly = { id: 'tool-step', seq: 20, role: 'assistant', turn: 8, parts: [{ kind: 'tool-call' }], rich: [] }
  const afterRenewal = JSON.parse(presentation.sessionView({ ...view, transcript: { ...view.transcript, sessionId: 'briefing', activeTurn: 8, messages: [toolsOnly], task: 'running' } }))
  assert.equal(afterRenewal.messages[0].processText, secondRunning.messages[2].processText)
  assert.equal(afterRenewal.messages[0].processActive, true)
  const otherSession = JSON.parse(presentation.sessionView({ ...view, transcript: { ...view.transcript, sessionId: 'other', activeTurn: 8, messages: [toolsOnly] } }))
  assert.equal(otherSession.messages[0].processText, undefined)
  const settled = JSON.parse(presentation.sessionView({ ...view, rich, transcript: { ...view.transcript, sessionId: 'briefing', messages: [toolsOnly] } }))
  assert.equal(settled.messages[0].processText, undefined)
  assert.equal(settled.messages[0].processActive, undefined)
})
