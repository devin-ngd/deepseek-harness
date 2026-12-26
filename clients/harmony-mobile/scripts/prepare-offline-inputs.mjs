/** Restore the sealed rc2.16 shell, navigation fix and rich-inline review sources locally. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, lstatSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve, sep } from 'node:path'

const read = path => JSON.parse(readFileSync(path))
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const verify = (path, sha) => assert.equal(hash(readFileSync(path)), sha, path)
const root = resolve('../..'), build = resolve('.build')
const directory = 'handoff/standard-plugin-workspace/source-candidates-3WTmmr'
const manifest = join(directory, 'manifest.json')
verify(manifest, '777648387bf5907e8b298576415d8d8c35b54cfa5de2d3c890fe45d066bd35f9')
const candidate = read(manifest).candidates.find(item => item.name === 'rich-inline')
const base = candidate.base
assert.match(base, /^[a-f0-9]{40}$/)
const receipt = read('evidence/desktop-hostfix-candidate-20261028.json')
const controls = read('evidence/rc2-controls-artifacts-0.0.0-rc2.16.json')
const targets = join(root, 'apps/desktop/.desktop-build/targets')
const hostDigest = 'ddf151881c55780b0f188c87abf592e26fa096486e582a7a549cd4328e40282b'
const resources = process.env.DSH_HARMONY_RC2_RESOURCES ?? readdirSync(targets, { withFileTypes: true })
  .filter(entry => entry.isDirectory() && entry.name.startsWith('win-x64'))
  .map(entry => join(targets, entry.name, 'unsigned-artifacts/win-unpacked/resources'))
  .find(dir => existsSync(join(dir, 'app.asar')) && hash(readFileSync(join(dir, 'app.asar'))) === hostDigest)
assert.ok(resources, 'Set DSH_HARMONY_RC2_RESOURCES to the original navigation-fixed desktop resources directory')
const archive = resolve(resources, 'app.asar')
const host = join(build, 'rc2-hostfix')
const opts = { windowsHide: true, maxBuffer: 128 * 1024 * 1024 }
const tar = args => execFileSync('tar', args, { ...opts, encoding: 'utf8' })
const local = path => {
  assert.ok(resolve(path).startsWith(build + sep), path)
  return path
}
function install(path, bytes) {
  local(path)
  if (existsSync(path)) return verify(path, hash(bytes))
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, bytes, { flag: 'wx' })
}
function extractGit(paths) {
  const scratch = mkdtempSync(join(build, 'rc2-source-'))
  const input = execFileSync('git', ['archive', base, ...paths], { ...opts, cwd: root })
  execFileSync('tar', ['-xf', '-', '-C', scratch], { ...opts, input })
  return scratch
}
function unpack(file, stage, sha) {
  verify(file, sha)
  local(stage)
  assert.equal(stage, join(dirname(stage), 'package'))
  const entries = tar(['-tzf', file]).trim().split(/\r?\n/).filter(name => !name.endsWith('/'))
  assert.ok(entries.length && entries.every(name => name.startsWith('package/') && !name.includes('\\') && !name.split('/').includes('..')))
  const scratch = mkdtempSync(join(build, 'rc2-package-'))
  tar(['-xzf', file, '-C', scratch])
  for (const name of entries) {
    const file = join(scratch, name)
    if (lstatSync(file).isDirectory()) continue
    assert.ok(lstatSync(file).isFile())
    install(join(dirname(stage), name), readFileSync(file))
  }
}
mkdirSync(build, { recursive: true })
assert.equal(receipt.version, '0.2.1-rc.2.20261028.1')
assert.equal(receipt.passed, true)
verify(archive, hostDigest)
const require = createRequire(join(root, 'apps/desktop/package.json'))
const asar = createRequire(require.resolve('app-builder-lib'))('@electron/asar')
const bytes = name => asar.extractFile(archive, name.replaceAll('/', sep))
assert.equal(JSON.parse(bytes('package.json')).version, receipt.version)
assert.equal(hash(bytes(receipt.hostFix.module)), receipt.hostFix.sha256)
assert.equal(receipt.hostFix.sha256, read('evidence/control-panel-shell-rc216-navigation-fix.json').rootHostArtifact.sha256)
for (const name of asar.listPackage(archive)) {
  if (!name.startsWith(sep + 'dsh' + sep)) continue
  const path = name.slice(1), entry = asar.statFile(archive, path)
  if (entry.files) continue
  assert.ok(!entry.link && resolve(host, path).startsWith(host + sep))
  install(join(host, path), bytes(path))
}
const scaffold = ['apps/web/tests/scaffold.ts', 'apps/web/tests/support.ts', 'apps/web/tests/prefix-proxy.ts',
  'packages/test-support/llm-replay', 'packages/test-support/session-snapshot', 'apps/cli/package.json', 'tsconfig.base.json']
const source = extractGit(scaffold)
const tracked = execFileSync('git', ['ls-tree', '-r', '--name-only', base, ...scaffold], { ...opts, cwd: root, encoding: 'utf8' })
for (const path of tracked.trim().split(/\r?\n/)) install(join(host, path), readFileSync(join(source, path)))
for (const [location, folder] of [['node_modules', ''], ['apps/web/dist', '@deepseek-ai/dsh-web-frontend/dist'],
  ['packages/bundle/base', '@deepseek-ai/dsh-base'], ['packages/bundle/web-app', '@deepseek-ai/dsh-web-app']]) {
  const to = join(host, location), from = join(host, 'dsh/node_modules', folder)
  mkdirSync(dirname(to), { recursive: true })
  if (!existsSync(to)) symlinkSync(from, to, 'junction')
  assert.equal(realpathSync(to), realpathSync(from))
}
const sidecars = join(resources, 'harmony-mobile-candidate')
assert.equal(controls.artifact.sha256, receipt.pluginSidecar.sha256)
const sidecar = join(sidecars, 'harmony-mobile-rc2.16.tgz')
verify(sidecar, receipt.pluginSidecar.sha256)
install(controls.artifact.path, readFileSync(sidecar))
unpack(controls.artifact.path, controls.stage, controls.artifact.sha256)
assert.equal(controls.files.length, 108)
for (const file of controls.files) verify(join(dirname(controls.stage), file.path), file.sha256)
unpack(join(sidecars, 'rich-inline-0.2.1-rc.2.tgz'), join(host, 'rich/package'), receipt.pluginSidecar.richInline.sha256)
console.log('Verified rc2.16, its rich-inline sidecar and the navigation-fixed Host', receipt.version)

const rich = read('evidence/workspace-rich-build.json')
const pkg = 'packages/experimental/rich-inline'
const checkout = join(build, 'workspace-core-checkout')
const paths = [pkg, 'tsconfig.base.client.json', 'tsconfig.base.json', 'tsconfig.client.json', 'tsconfig.host.json', 'tsconfig.json', 'tsconfig.node.base.json']
const original = extractGit(paths)
const overlay = new Map()
for (const file of candidate.files) {
  assert.ok(file.path.startsWith(pkg + '/') && !file.path.includes('..'))
  const from = join(directory, 'rich-inline', file.path)
  if (file.baseSha256) verify(join(original, file.path), file.baseSha256)
  verify(from, file.candidateSha256)
  overlay.set(file.path, from)
}
const originals = execFileSync('git', ['ls-tree', '-r', '--name-only', base, pkg], { ...opts, cwd: root, encoding: 'utf8' })
for (const path of new Set([...originals.trim().split(/\r?\n/), ...overlay.keys()])) {
  install(join(checkout, path), readFileSync(overlay.get(path) ?? join(original, path)))
}
for (const file of paths.slice(1)) {
  install(join(checkout, file), readFileSync(join(original, file)))
}
assert.equal(Object.keys(rich.sourceInputs).length, 22)
for (const [path, sha] of Object.entries(rich.sourceInputs)) verify(local(path), sha)
const bundle = read('evidence/workspace-review-bundle.json')
const plugin = bundle.artifacts.find(item => item.file.startsWith('rich-inline-'))
unpack(join(bundle.destination, plugin.file), rich.stage, plugin.sha256)
for (const [path, sha] of Object.entries({ ...rich.hostSha256, 'lib/client.js': rich.clientSha256 })) verify(join(rich.stage, path), sha)
console.log('Verified the rich-inline checkout and review build')
