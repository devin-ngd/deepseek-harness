/** Offline bundle generation preserves evaluation order and rejects unrecognized recovery code. */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { finalizeBundle } from '../scripts/finalize-bundle.mjs'

async function fixture(t, code) {
  const build = join(import.meta.dirname, '../.build')
  await mkdir(build, { recursive: true })
  const root = await mkdtemp(join(build, 'bundle-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'entry.mjs')
  await writeFile(file, code)
  return file
}

test('generated choices evaluate one branch and preserve the receiver on a second build', async t => {
  const file = await fixture(t, 'export function choose(left, right, fail) { return left ? right ? this.value : 0 : fail() }')
  await finalizeBundle(file)
  const once = await readFile(file, 'utf8')
  await finalizeBundle(file)
  assert.equal(await readFile(file, 'utf8'), once)
  const { choose } = await import(pathToFileURL(file))
  assert.equal(choose.call({ value: 17 }, true, true, assert.fail), 17)
  assert.equal(choose(true, false, assert.fail), 0)
  assert.equal(choose(false, true, () => 2), 2)
})

test('only recognized bundled recovery code is rewritten and keeps the fallback', async t => {
  const file = await fixture(t, 'export function parse(text) { try { return JSON.parse(text) } catch {} return null }')
  await finalizeBundle(file)
  const { parse } = await import(pathToFileURL(file))
  assert.equal(parse('123'), 123)
  assert.equal(parse('['), null)
  for (const code of ['try { run() } catch {}', 'try { run(); JSON.parse(text) } catch {}']) {
    await writeFile(file, code)
    await assert.rejects(finalizeBundle(file), /Unknown bundle recovery path/)
    assert.equal(await readFile(file, 'utf8'), code)
  }
})
