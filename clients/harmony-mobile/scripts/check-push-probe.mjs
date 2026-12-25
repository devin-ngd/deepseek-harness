/** Phase-one Push Kit integration acceptance: static, keyless, no device. Checks token-free status/log, locale ownership, paired-only entry, the carrier registration method and the credentials store contract. */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { productLayoutParser, productButtonActions } from './product-layout-audit.mjs'

const root = join(import.meta.dirname, '..')
const read = path => readFile(join(root, path), 'utf8')
const page = await read('harmony/entry/src/main/ets/pages/Index.ets')
const probe = await read('harmony/entry/src/main/ets/native/NativePushRegistration.ets')
const strings = JSON.parse(await read('harmony/entry/src/main/resources/base/element/string.json')).string
const module = JSON.parse(await read('harmony/entry/src/main/module.json5'))
const relay = await read('desktop-plugin/src/device-binding-relay.ts')
const store = await read('desktop-plugin/src/device-push-registration.ts')
const command = await read('desktop-plugin/src/device-binding-command.ts')
const protocol = await read('src/device-push-protocol.ts')
const names = new Set(strings.map(row => row.name))
assert.equal(names.size, strings.length, 'string resources must be unique')

// HarmonyOS NEXT Developer Beta2 and later derive the Push Kit client identity from the signed application; no metadata gate remains.
assert.doesNotMatch(JSON.stringify(module), /metadata|push_client_id|client_id/, 'module.json5 must not inject a client_id')
assert.doesNotMatch(probe + page, /push_client_id|metadataClientId|CLIENT_ID_METADATA|unconfigured|client_id/, 'no client_id gate, injection or copy remains')

// Token protection: the token is a local that is cleared after delivery; no publish, log or status carries the token or its length.
assert.match(probe, /try \{ result = token\.length > 0 \? await this\.register\(token\) : 'rejected' \}\s*\n\s*catch \(error\) \{ void error; result = 'rejected' \}\s*\n\s*finally \{ token = '' \}/, 'token must be cleared after the single delivery')
assert.doesNotMatch(probe, /tokenLength|token\.length\s*[;,)]|length=/, 'status and logs must not carry a token length')
for (const line of probe.split('\n').filter(value => /this\.log\(/.test(value))) assert.doesNotMatch(line, /\btoken\b/, 'log lines must not carry the token: ' + line.trim())
assert.match(probe, /interface NativePushStatus \{ state: NativePushState; notificationEnabled: boolean \}/, 'status carries only a fixed state and a flag')
assert.match(probe, /if \(!enabled && this\.status\.notificationEnabled\) this\.set\(\{ state: 'denied', notificationEnabled: false \}\)/, 'a revoked permission must downgrade a registered device on refresh')
assert.match(probe, /else if \(enabled !== this\.status\.notificationEnabled\) this\.set\(\{ state: this\.status\.state, notificationEnabled: enabled \}\)/, 'an unchanged permission must keep the previous state on refresh')
assert.doesNotMatch(probe, /\.\.\.this\.status/, 'ArkTS forbids object spread')

// Every push string used by the page is locale-owned and declared; obsolete gap copy is gone.
const used = [...page.matchAll(/\$r\('app\.string\.(push_[a-z_]+)'/g)].map(match => match[1])
for (const name of used) assert.ok(names.has(name), 'missing string resource: ' + name)
assert.ok(used.length >= 12, 'every push state needs a label')
assert.ok(!names.has('push_state_unconfigured') && !names.has('push_state_desktop_channel_missing'), 'obsolete client_id and missing-channel copy must be deleted')
assert.ok(!strings.some(row => /client_id|%d/.test(row.value) && row.name.startsWith('push_')), 'no push copy mentions client_id or a token length')

// Entry is explicit and gated to paired users on the device page; the token goes through the product owner, never a copied value.
const ts = await productLayoutParser()
const buttons = productButtonActions(ts, page)
const enable = buttons.find(row => row.id === 'product-push-enable')
assert.ok(enable, 'the push enable button must exist')
assert.match(enable.enabled, /pushEntryAvailable\(\)/, 'the button must be gated by pushEntryAvailable')
assert.match(enable.onClick, /enablePush\(\)/, 'the button must run the explicit registration')
assert.match(page, /if \(this\.view\.pairing === 'paired'\)/, 'the push section must stay inside the paired-only block')
assert.match(page, /\(token: string\) => this\.product\.registerPushToken\(token\)/, 'the token must be delivered through the product owner over the paired carrier')
assert.match(page, /onPageShow\(\): void \{ this\.push\.refresh\(/, 'a foreground refresh must re-read the notification permission')

// Desktop: a dedicated bounded carrier method stores the token under the authenticated binding; the device grant list is untouched.
assert.match(relay, /data\.method === 'push-register'/, 'the relay must expose the dedicated push-register method')
assert.match(relay, /fields\(candidate, \['method', 'token'\]\)/, 'the phone cannot supply binding, route or device fields')
assert.match(relay, /this\.plan\.route === undefined \? this\.plan\.paired : this\.plan\.route\.offer\.binding/, 'registration is bound to the authenticated binding record, not a phone-supplied field')
assert.doesNotMatch(await read('src/device-operations.ts'), /push/, 'the device grant signature list must not gain a push operation')
assert.match(protocol, /z\.object\(\{ token: pushTokenSchema \}\)\.strict\(\)/, 'the registration body rejects unknown fields')
assert.match(store, /credentialKey\('[a-z0-9-]+', 'push-' \+ createHash\('sha256'\)\.update\(JSON\.stringify\(\[desktopId, 'desktop', deviceId\]\)\)/, 'tokens live in the existing credentials provider under a device-scoped key')
assert.match(store, /stored\[field\] === expected\[field\]/, 'a stored token is returned only while identity, epoch and credentials still match')
assert.match(store, /parsed\.revoked\) throw new Error\('device push binding denied'\)/, 'a revoked binding can neither register nor resolve')
assert.match(command, /prepared\.owner\.revoke\(this\.authority\), prepared\.push\.clear\(\)/, 'desktop revocation must clear the stored token')

// The newest native build evidence must include the registration source and succeed; an older or missing record does not count.
const { readdir } = await import('node:fs/promises')
const builds = (await readdir(join(root, 'evidence/native-build'))).filter(name => /^\d{4}-\d{2}-\d{2}T[\d-]+Z\.json$/.test(name)).sort()
const latest = builds.at(-1)
assert.ok(latest, 'a native build evidence record is required')
const build = JSON.parse(await readFile(join(root, 'evidence/native-build', latest), 'utf8'))
assert.equal(build.exitCode, 0, 'the newest native build must succeed: ' + latest)
assert.equal(build.sourceArkTsCompiled, true)
assert.ok(Object.keys(build.sourceHashes).some(path => path.endsWith('NativePushRegistration.ets')), 'the compiled inputs must include the push registration')
assert.ok(Object.keys(build.sourceHashes).some(path => path.endsWith('ProductCore.js')), 'the compiled inputs must include the rebuilt product core')

console.log('PASS: push integration static acceptance; token-free status/log, locale-owned labels, paired-only entry, bounded carrier registration, credentials store and revocation verified')
