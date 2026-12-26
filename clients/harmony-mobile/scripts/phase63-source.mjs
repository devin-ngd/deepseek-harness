/** Recreate the alpha.4 source test inputs without changing the main checkout. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, symlink, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const project = fileURLToPath(new URL('../', import.meta.url))
const root = resolve(project, '../..')
await mkdir(join(project, '.build'), { recursive: true })
const world = await mkdtemp(join(project, '.build/alpha4-'))
const locator = JSON.parse(await readFile(join(project, 'projection-source.json'), 'utf8'))
const patch = await readFile(join(project, 'evidence/phase63-upstream.patch'))
const receipt = JSON.parse(await readFile(join(project, 'evidence/phase63-summary.json'), 'utf8'))
assert.equal(receipt.schema, 'harmony-alpha4-candidate/1')
assert.match(locator.baseCommit, /^[a-f0-9]{40}$/)
assert.equal(locator.baseCommit, receipt.sourceBase)
assert.equal(createHash('sha256').update(patch).digest('hex'), receipt.upstreamPatch.sha256)
assert.equal(createHash('sha256').update(patch).digest('hex'), 'd871a7357873a1f10c4e3ffedb60ccb5e438fb869a1b94205d4aa7de1c416fed')
const opts = { cwd: root, windowsHide: true, maxBuffer: 128 * 1024 * 1024 }
const archive = execFileSync('git', ['archive', locator.baseCommit, 'packages', 'vendor', 'tsconfig.base.json', 'tsconfig.base.client.json', 'tsconfig.node.base.json'], opts)
execFileSync('tar', ['-xf', '-', '-C', world], { ...opts, input: archive })
const directory = relative(root, world).replaceAll('\\', '/')
execFileSync('git', ['apply', '--include=' + directory + '/packages/**', '--directory=' + directory], { ...opts, input: patch })
const require = createRequire(join(root, 'package.json')), ts = require('typescript')
const config = ts.readConfigFile(join(world, 'tsconfig.base.json'), ts.sys.readFile)
assert.equal(config.error, undefined)
// Keep the historical event augmentations and vendor projects separate from the current product.
const dependency = join(world, 'node_modules/@standard-schema')
await mkdir(dependency, { recursive: true })
await symlink(await realpath(join(root, 'vendor/cordis/node_modules/@standard-schema/spec')), join(dependency, 'spec'), 'junction')
execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-b', 'vendor/cordis', 'vendor/schemastery'],
  { ...opts, cwd: world, stdio: ['ignore', 'inherit', 'inherit'] })
const parsed = ts.parseJsonConfigFileContent({
  compilerOptions: { ...config.config.compilerOptions, composite: false, incremental: false, noEmit: true, jsx: 'react-jsx',
    typeRoots: [join(root, 'node_modules/@types')], paths: { ...config.config.compilerOptions.paths, '@phase63/*': ['./*'] } },
  references: ['vendor/cordis', 'vendor/cosmokit', 'vendor/schemastery'].map(path => ({ path })),
  files: [join(project, 'integration/phase63-upstream.spec.ts'), join(world, 'packages/core/agent/src/runtime-types.ts'),
    join(world, 'packages/session/session-projection/src/types.ts')],
}, ts.sys, world)
const program = ts.createProgram({ rootNames: parsed.fileNames, options: parsed.options, projectReferences: parsed.projectReferences })
const diagnostics = [...parsed.errors, ...ts.getPreEmitDiagnostics(program)]
if (diagnostics.length) throw new Error(ts.formatDiagnostics(diagnostics, {
  getCurrentDirectory: () => project, getCanonicalFileName: name => name, getNewLine: () => '\n',
}))
const paths = Object.entries(config.config.compilerOptions.paths)
  .filter(([name]) => !name.includes('*'))
  .map(([name, values]) => [name, resolve(world, values[0]).replaceAll('\\', '/')])
const shared = pathToFileURL(join(project, '.build/upstream-vitest-shared.js')).href
await writeFile(join(world, 'config.mjs'), `import { standardDecoratorPlugin, vitestExecArgv } from ${JSON.stringify(shared)}
const paths = new Map(${JSON.stringify(paths)})
export default {
  root: ${JSON.stringify(root)},
  cacheDir: ${JSON.stringify(join(world, 'cache'))},
  resolve: { alias: [{find: /^@phase63\\//, replacement: ${JSON.stringify(world.replaceAll('\\','/') + '/')}}] },
  plugins: [{ name: 'alpha4-source', enforce: 'pre', async resolveId(name, importer) {
    if (paths.has(name)) return this.resolve(paths.get(name), importer, {skipSelf:true})
  } }, standardDecoratorPlugin()],
  test: { environment: 'node', pool: 'forks', execArgv: vitestExecArgv,
    include: ['clients/harmony-mobile/integration/phase63-upstream.spec.ts'],
    testTimeout: 20000, hookTimeout: 20000, teardownTimeout: 15000 }
}`)
console.log(world)
