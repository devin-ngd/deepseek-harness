/** Cover each integration file once with its owning launcher and reject incomplete reports. */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const project = fileURLToPath(new URL('../', import.meta.url))
const { dshRoot: root } = JSON.parse(await readFile(join(project, 'source.json'), 'utf8'))
const offline = process.argv.length === 3 && process.argv[2] === '--offline'
assert.ok(offline, 'Expected --offline. Emulator acceptance has separate launchers.')
await mkdir(join(project, '.build'), { recursive: true })
const world = await mkdtemp(join(project, '.build/integration-'))
const env = Object.fromEntries(['PATH', 'PATHEXT', 'SystemRoot', 'windir', 'ComSpec'].filter(key => process.env[key]).map(key => [key, process.env[key]]))
Object.assign(env, { TEMP: world, TMP: world, NO_COLOR: '1', DSH_TELEMETRY_DISABLED: '1',
  DSH_SNAPSHOT: 'replay', DSH_SNAPSHOT_REPLAY_ONLY: '1', DSH_HARMONY_INTEGRATION_WORLD: world })
if (process.env.DSH_HARMONY_RC2_RESOURCES) env.DSH_HARMONY_RC2_RESOURCES = process.env.DSH_HARMONY_RC2_RESOURCES
const run = async (label, args, cwd = project) => {
  console.log('Running', label)
  const log = join(world, label + '.log')
  try {
    const { stdout, stderr } = await promisify(execFile)(process.execPath, args, { cwd, env, windowsHide: true, maxBuffer: 32 * 1024 * 1024 })
    await writeFile(log, stdout + stderr)
    return stdout.trim().split(/\r?\n/).at(-1)
  } catch (error) {
    await writeFile(log, (error.stdout ?? '') + (error.stderr ?? ''))
    throw new Error(label + ' failed. See ' + log)
  }
}
const files = (await readdir(join(project, 'integration'))).filter(name => name.endsWith('.spec.ts')).sort()
const specs = (names, directory = 'integration') => names.map(name => 'clients/harmony-mobile/' + directory + '/' + name)
const workspace = new Map([
  ['workspace', ''], ['workspace-wire', '--wire'], ['workspace-access', '--access'],
  ['session-creation', '--creation'], ['workspace-command-claim', '--command-claim'],
  ['device-workspace-command', '--device-command'], ['workspace-device-command-ui', '--device-command-ui'],
  ['workspace-rich-seam', '--rich-source'], ['workspace-rich', '--rich-review'],
])
const device = ['workspace-emulator.spec.ts', 'session-creation-emulator.spec.ts']
const panels = ['control-panel-shell.spec.ts', 'control-settings-shell.spec.ts']
const legacy = 'phase63-upstream.spec.ts'
const special = [...device, ...panels, legacy, ...Array.from(workspace.keys(), key => key + '.spec.ts')]
for (const file of special) assert.ok(files.includes(file), 'Missing scenario ' + file)
const general = files.filter(file => !special.includes(file))
const seen = new Set(), reports = []
const verify = async (path, expected) => {
  const data = JSON.parse(await readFile(path, 'utf8'))
  assert.ok(data.success && data.numFailedTestSuites === 0 && data.numPassedTests > 0 && data.numPassedTests === data.numTotalTests, path)
  const names = data.testResults.map(test => resolve(test.name))
  assert.deepEqual(names.sort(), expected.map(file => resolve(root, file)).sort(), path)
  for (const suite of data.testResults) {
    const name = resolve(suite.name)
    assert.ok(!seen.has(name) && suite.status === 'passed' && suite.assertionResults.length > 0, name)
    assert.ok(suite.assertionResults.every(test => test.status === 'passed'), name)
    seen.add(name)
  }
  reports.push({ path, count: data.numPassedTests })
  console.log('Passed', data.numPassedTests, path)
}
const vitest = async (label, config, names, directory) => {
  const report = join(world, label + '.json')
  await run(label, [join(root, 'node_modules/vitest/vitest.mjs'), 'run', '--configLoader', 'native', '--config', config,
    '--reporter=json', '--outputFile=' + report, ...specs(names, directory)], root)
  await verify(report, specs(names, directory))
}
console.log('Reports', world)
await run('restore', ['scripts/prepare-offline-inputs.mjs'])
await run('paired', ['scripts/phase40-native-substitute.mjs'])
await run('product', ['scripts/product-native-substitute.mjs'])
await vitest('general', join(project, 'integration/vitest.config.mjs'), general)
const alpha = await run('prepare-alpha4', ['scripts/phase63-source.mjs'])
await vitest('alpha4', join(alpha, 'config.mjs'), [legacy])
for (const [name, flag] of workspace) {
  const result = JSON.parse(await run(name, ['scripts/check-workspace.mjs', ...(flag ? [flag] : [])]))
  assert.equal(result.passed, true)
  const expected = specs([name + '.spec.ts'])
  if (flag === '--rich-source') {
    for (const client of ['controller', 'preview']) expected.push(join(project, '.build/workspace-core-checkout/packages/experimental/rich-inline/tests', client + '.client.spec.ts'))
  }
  await verify(result.report, expected)
}
for (const file of panels) {
  const flags = file === panels[0] ? [] : ['--source-settings']
  const result = JSON.parse(await run(file, ['scripts/check-control-panel-shell.mjs', ...flags]))
  assert.equal(result.completeDshShellQualified, true)
  await verify(join(result.world, 'vitest.json'), specs([file]))
}
const network = (await readdir(join(project, 'network-tests'))).filter(name => name.endsWith('.spec.ts')).sort()
const sentinel = 'phase26-sentinel.spec.ts'
assert.ok(network.includes('phase11.spec.ts') && network.includes(sentinel))
const networkConfig = join(project, 'network-tests/vitest.config.mjs')
await vitest('network', networkConfig, network.filter(file => file !== sentinel), 'network-tests')
// Reopen the just-closed cancelled session in a separate process without allocating another replay turn.
env.DSH_HARMONY_PHASE26_SOURCE = 'phase11'
await vitest('phase26', networkConfig, [sentinel], 'network-tests')
for (const file of network) assert.ok(seen.has(resolve(project, 'network-tests', file)), file)
const deferred = device
for (const file of files) assert.equal(seen.has(resolve(project, 'integration', file)), !deferred.includes(file), file)
const summary = { world, reports, files, network, phase26Source: 'synthetic-phase11', deferred, passed: reports.reduce((total, report) => total + report.count, 0) }
await writeFile(join(world, 'summary.json'), JSON.stringify(summary, null, 2) + '\n')
console.log(JSON.stringify(summary))
