/** Check the paired desktop deployment without opening either transport. */
import assert from 'node:assert/strict'
import { stat, readFile } from 'node:fs/promises'
import test from 'node:test'
import { load } from 'js-yaml'

async function checkProfile(patch) {
  const group = patch.flatMap(entry => entry.insert ?? []).find(entry => entry.id === 'harmony-mobile-normal-identity')
  assert.equal(group?.name, 'cordis:group')
  assert.ok(!group.disabled, 'Desktop phone identity group is disabled')
  const device = group.config.find(entry => entry.name === '@deepseek-ai/dsh-experimental-harmony-mobile/device')
  assert.ok(device && !device.disabled)
  assert.equal(device.config.enabled, true)
  assert.equal(device.config.connectionMode ?? 'paired', 'paired')
  assert.ok(device.config.lan?.port > 0 && device.config.wss?.host)
  const provider = group.config.find(entry => entry.id === 'harmony-original-credentials')
  assert.ok(provider && !provider.disabled)
  const file = await stat(provider.config.path)
  assert.ok(file.isFile() && file.size > 0, 'Saved desktop identity store is empty')
}

test('paired startup requires an enabled group and an existing identity store', async () => {
  const provider = { id: 'harmony-original-credentials', config: { path: new URL('./missing-identity.yaml', import.meta.url) } }
  const group = { id: 'harmony-mobile-normal-identity', name: 'cordis:group', disabled: true, config: [
    { name: '@deepseek-ai/dsh-experimental-harmony-mobile/device', disabled: false,
      config: { enabled: true, lan: { port: 17847 }, wss: { host: 'relay.example' } } },
  ] }
  group.config.push(provider)
  const patch = [{ insert: [group] }]
  await assert.rejects(checkProfile(patch), /identity group is disabled/)
  delete group.disabled
  await assert.rejects(checkProfile(patch), { code: 'ENOENT' })
  provider.config.path = new URL(import.meta.url)
  await checkProfile(patch)
})

if (process.env.FEIJIAN_DESKTOP_PATCH) {
  test('selected desktop patch enables paired LAN and relay startup', async () => {
    await checkProfile(load(await readFile(process.env.FEIJIAN_DESKTOP_PATCH, 'utf8')))
  })
}
