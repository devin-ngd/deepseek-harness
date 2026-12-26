/** Materialize retained interpreters with compatible shared sources under the lab. */
import assert from 'node:assert/strict'
import locator from '../projection-source.json' with { type: 'json' }
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile, mkdtemp, rename, rm, stat } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'

const rich = 'packages/experimental/rich-inline/src'
const interpreters = ['message-projections.ts', 'source-projection.ts', 'tool-source-projection.ts']
const shared = ['types.ts', 'validate.ts', 'authored.ts', 'limits.ts', 'usage.ts']
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
// The three interpreters include the mobile extraction patch, absent from the base revision.
const retainedHashes = {
  'message-projections.ts': 'b3962a35e0acd508f4e8a581832e450130167a538baeb4d972a42393b39e810d',
  'source-projection.ts': '4bc6d60d42cb55c886edf787526bbaee1f5c0a5067af2aff382aa7bd41a084cd',
  'tool-source-projection.ts': '41d564a8d36ef267831b965364be6eb0fcfbc600ce371c6df5f1ec078fb32f9a',
  'authored.ts': '879355baabcd1cec768ff139592d06e9a79a9e00c5cf486d56243600e9ce4e24',
  'limits.ts': '1d08958c5c45b07338b91d51287a94e1845cc4344f1297d8e9d5689f6c5a7b6e',
  'types.ts': '3606778e7895461faaa80c396003803e6c86b3ac171c0600ab69a26ac8628678',
  'usage.ts': '709985621f667151997624d03872073fcb295f4e6c1f1d43dd649295dc771b8e',
  'validate.ts': 'd0dbdee7b3b74aaa2ebbf149a0bba2c83f43f8a3acc7125259c3b876d6828f5c',
}

/** @param project - lab directory. @param root - current read-only source root. @param spec - retained source locator. @returns verified generated input directory and original source hashes; changed interpreter dependencies refuse. */
export async function prepareProjectionInputs(project, root, spec) {
  assert.equal(spec.entry, rich + '/shared/message-projections.ts')
  const pinned = spec.baseCommit === locator.baseCommit && spec.qualification === 'alpha4-source-extraction-under-test'
  let bundled = false
  try { await stat(spec.checkout) }
  catch (error) {
    if (!pinned || error.code !== 'ENOENT') throw error
    bundled = true
  }
  for (const name of shared) {
    const file = rich + '/shared/' + name
    const retained = bundled ? null : await readFile(resolve(spec.checkout, file))
    const expected = (() => {
      if (retained === null) return retainedHashes[name];
      return hash(name === 'types.ts'
      ? retained.toString('utf8').replace(
        "import type { MessageId } from '@deepseek-ai/dsh-llm/brand'",
        "import type { MessageId } from '@deepseek-ai/dsh-llm/types'",
      )
      : retained);
    })()
    if (pinned) assert.equal(expected, retainedHashes[name], 'Retained source changed: ' + file)
    const currentHash = hash(await readFile(resolve(root, file)))
    // RC4 adds RichClientConfig and its type-only imports to the retained declarations.
    if (name === 'types.ts' && expected === retainedHashes[name]
      && currentHash === '073567ba238b17e8d6cd935b43e6f3173d6363834cfab585b27e6ba01412426b') continue
    // The current validator spells out the canonical key comparator.
    if (pinned && name === 'validate.ts') {
      assert.equal(currentHash, '6307320465285c669a90426d02c43727837d4d0f7c15c760f143f1937e57a5fc', 'Current validator changed: ' + file)
      continue
    }
    assert.equal(expected, currentHash, 'Retained projection dependency differs: ' + file)
  }
  const inputs = await Promise.all([
    ...interpreters.map(name => ({ path: 'shared/' + name, source: bundled
      ? resolve(import.meta.dirname, 'retained-projections', name) : resolve(spec.checkout, rich, 'shared', name) })),
    ...[...shared, 'theme.ts'].map(name => ({ path: 'shared/' + name, source: resolve(root, rich, 'shared', name) })),
    { path: 'client/guest-sdk.ts', source: resolve(root, rich, 'client/guest-sdk.ts') },
  ].map(async input => { const bytes = await readFile(input.source); return { ...input, bytes, sha256: hash(bytes) } }))
  const files = inputs.map(({ path, source, sha256 }) => ({ path, source, sha256 }))
  if (pinned) for (const name of interpreters) {
    const expected = bundled && name === 'message-projections.ts'
      ? '2ddfa1e692fc6ea2fbdcddd999e93d4b1632855098568c3052f82da124467e04'
      : retainedHashes[name]
    assert.equal(files.find(file => file.path === 'shared/' + name).sha256, expected, 'Retained interpreter changed: ' + name)
  }
  const manifest = JSON.stringify({ schema: 'mobile-projection-inputs/1', files }, null, 2) + '\n'
  const directory = join(project, '.build/projection-inputs-' + hash(manifest))
  const verify = async () => {
    for (const input of inputs) assert.equal(hash(await readFile(join(directory, input.path))), input.sha256, 'Generated projection input changed: ' + join(directory, input.path))
    assert.equal(await readFile(join(directory, 'manifest.json'), 'utf8'), manifest, 'Generated projection manifest changed')
  }
  try { await verify() }
  catch (error) {
    if (error.code !== 'ENOENT') throw error
    const buildRoot = resolve(project, '.build'); await mkdir(buildRoot, { recursive: true })
    const pending = await mkdtemp(join(buildRoot, 'projection-pending-'))
    try {
      for (const input of inputs) { const path = join(pending, input.path); await mkdir(dirname(path), { recursive: true }); await writeFile(path, input.bytes, { flag: 'wx' }) }
      await writeFile(join(pending, 'manifest.json'), manifest, { flag: 'wx' })
      try { await rename(pending, directory) }
      catch (error) { if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error.code)) throw error }
      await verify()
    } finally {
      assert.ok(resolve(pending).startsWith(buildRoot + sep))
      await rm(pending, { recursive: true, force: true })
    }
  }
  return { directory, manifest: join(directory, 'manifest.json'), files }
}
