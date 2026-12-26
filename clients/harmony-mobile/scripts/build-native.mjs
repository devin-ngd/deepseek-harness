/** Build the unsigned synthetic HAP with an already installed official toolchain; never install dependencies, sign, deploy or start a daemon. */
import { readFile, writeFile, mkdir, stat, realpath, symlink, readdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { resolve, join, isAbsolute, delimiter } from 'node:path'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { verifyWireFields } from './wire-fields-verify.mjs'
import { auditProductLayout, productLayoutParser } from './product-layout-audit.mjs'
import { verifyNativeJsImports } from './native-js-imports.mjs'

const client = resolve(import.meta.dirname, '..')
const projectArgs = process.argv.slice(2).filter(value => value.startsWith('--project='))
if (projectArgs.length > 1 || projectArgs.some(value => !/^--project=\.build[\\/]native-controls-[A-Za-z0-9_-]+$/.test(value))) throw new Error('Select one isolated native controls compile directory.')
const variantArgs = process.argv.slice(2).filter(value => !value.startsWith('--project='))
if (projectArgs.length > 0 && variantArgs.length > 0) throw new Error('A controls compile directory cannot select a historical variant.')
const variants = new Set(['--network-test', '--crypto-test', '--pairing-test', '--pairing-flow-test', '--paired-product-test', '--product-test', '--first-use-wiring', '--first-use-test', '--identity-presence', '--enrollment-diagnostics', '--enrollment-parser-diagnostics', '--native-util-binding', '--huks-sign-purpose', '--candidate-mobile', '--connection-diagnostics', '--renewal-candidate', '--data-channel-candidate'])
variants.add('--data-channel-order-candidate')
variants.add('--history-candidate')
variants.add('--control-diagnostics-candidate')
if (variantArgs.some(value => !variants.has(value)) || variantArgs.length > 1) throw new Error('Select one declared native build variant.')
const networkTest = process.argv.includes('--network-test')
const cryptoTest = process.argv.includes('--crypto-test')
const pairingTest = process.argv.includes('--pairing-test')
const pairingFlowTest = process.argv.includes('--pairing-flow-test')
const pairedProductTest = process.argv.includes('--paired-product-test')
const productTest = process.argv.includes('--product-test') || projectArgs.length > 0
const workspaceReview = ['--project=.build/native-controls-workspace-review', '--project=.build/native-controls-creation-review', '--project=.build/native-controls-keyboard-review', '--project=.build/native-controls-keyboard-focus-review', '--project=.build/native-controls-cipher-review', '--project=.build/native-controls-cipher-diagnostic-boot-review', '--project=.build/native-controls-creation-cipher-review', '--project=.build/native-controls-cipher-keyboard-review', '--project=.build/native-controls-keyboard-web-control', '--project=.build/native-controls-resource-review', '--project=.build/native-controls-plugin-review', '--project=.build/native-controls-plugin-host-review', '--project=.build/native-controls-plugin-cipher-review'].includes(projectArgs[0]) || /^--project=\.build[\\/]native-controls-workspace-startup-rc2-\d+$/.test(projectArgs[0] ?? '') || /^--project=\.build[\\/]native-controls-cipher-diagnostic-rc2-\d+-review$/.test(projectArgs[0] ?? '') || /^--project=\.build[\\/]native-controls-creation-cipher-rc2-\d+-review$/.test(projectArgs[0] ?? '')
const firstUseWiring = process.argv.includes('--first-use-wiring')
const identityPresence = process.argv.includes('--identity-presence')
const enrollmentDiagnostics = process.argv.includes('--enrollment-diagnostics')
const enrollmentParserDiagnostics = process.argv.includes('--enrollment-parser-diagnostics')
const nativeUtilBinding = process.argv.includes('--native-util-binding')
const renewalCandidate = process.argv.includes('--renewal-candidate')
const historyCandidate = process.argv.includes('--history-candidate')
const controlDiagnosticsCandidate = process.argv.includes('--control-diagnostics-candidate')
const dataChannelOrderCandidate = process.argv.includes('--data-channel-order-candidate')
const dataChannelCandidate = process.argv.includes('--data-channel-candidate') || dataChannelOrderCandidate
const connectionDiagnostics = process.argv.includes('--connection-diagnostics')
const candidateMobile = process.argv.includes('--candidate-mobile') || connectionDiagnostics || renewalCandidate || dataChannelCandidate || historyCandidate || controlDiagnosticsCandidate
const huksSignPurpose = process.argv.includes('--huks-sign-purpose') || candidateMobile
const firstUseTest = process.argv.includes('--first-use-test') || firstUseWiring || identityPresence || enrollmentDiagnostics || enrollmentParserDiagnostics || nativeUtilBinding || huksSignPurpose
if ([networkTest, cryptoTest, pairingTest, pairingFlowTest, pairedProductTest, productTest, firstUseTest].filter(Boolean).length > 1) throw new Error('Select one isolated native test variant.')
const native = (() => {
  if (projectArgs.length > 0) return resolve(client, projectArgs[0].slice('--project='.length));
  return join(client, (() => {
  if (controlDiagnosticsCandidate) return '.build/native-control-diagnostics-project';
  if (historyCandidate) return '.build/native-history-candidate-project';
  if (dataChannelOrderCandidate) return ".build/native-data-channel-order-project";
  if (dataChannelCandidate) return ".build/native-data-channel-project";
  if (renewalCandidate) return '.build/native-renewal-candidate-project';
  if (connectionDiagnostics) return '.build/native-connection-diagnostics-project';
  if (candidateMobile) return '.build/native-candidate-mobile-project';
  if (huksSignPurpose) return '.build/native-huks-sign-purpose-project';
  if (nativeUtilBinding) return '.build/native-util-binding-project';
  if (enrollmentParserDiagnostics) return '.build/native-enrollment-parser-project';
  if (enrollmentDiagnostics) return '.build/native-enrollment-diagnostics-project';
  if (identityPresence) return '.build/native-identity-presence-project';
  if (firstUseWiring) return '.build/native-first-use-wiring-project';
  if (firstUseTest) return '.build/native-first-use-project';
  if (productTest) return '.build/native-offline-product-project';
  if (pairedProductTest) return '.build/native-paired-product-project';
  if (pairingFlowTest) return '.build/native-pairing-flow-project';
  if (pairingTest) return '.build/native-pairing-project';
  if (cryptoTest) return '.build/native-crypto-project';
  return networkTest ? '.build/native-network-project' : 'harmony';
})());
})()
await verifyWireFields(client, native)
const platform = JSON.parse(await readFile(join(native, 'platform.json'), 'utf8'))
if (!platform.installedToolchainConfirmed || !isAbsolute(platform.installedIdeDirectory ?? '')) {
  throw new Error('Native build requires an explicitly confirmed installed official toolchain.')
}
const ide = platform.installedIdeDirectory
const product = JSON.parse(await readFile(join(ide, 'product-info.json'), 'utf8'))
const sdk = JSON.parse(await readFile(join(ide, 'sdk/default/sdk-pkg.json'), 'utf8')).data
if (product.version !== platform.installedIdeVersion || sdk.version !== platform.installedSdkVersion || Number(sdk.apiVersion) !== platform.installedSdkApi) {
  throw new Error('Installed IDE/SDK differs from the recorded versions; inspect and record it before building.')
}
if (firstUseTest || productTest) auditProductLayout(await productLayoutParser(), await readFile(join(native, 'entry/src/main/ets/pages/Index.ets'), 'utf8'))
const module = JSON.parse(await readFile(join(native, 'entry/src/main/module.json5'), 'utf8'))
const profile = JSON.parse(await readFile(join(native, 'build-profile.json5'), 'utf8'))
const app = JSON.parse(await readFile(join(native, 'AppScope/app.json5'), 'utf8'))
const workspaceCacheReview = /^--project=\.build[\\/]native-controls-workspace-startup-rc2-\d+$/.test(projectArgs[0] ?? '')
  && app.app.bundleName === 'local.dsh.mobile.workspacecachecheck' && /^0\.0\.0-rc2\.\d+-cachecheck$/.test(app.app.versionName)
const expectedPermissions = networkTest || firstUseTest || productTest || !cryptoTest && !pairingTest && !pairingFlowTest && !pairedProductTest ? [{ name: 'ohos.permission.INTERNET' }] : []
if (productTest && projectArgs.length > 0 && /"inspectNetwork": true\b/.test(await readFile(join(native, 'entry/src/main/ets/product/ProductConfiguration.ets'), 'utf8'))) {
  expectedPermissions.push({ name: 'ohos.permission.GET_NETWORK_INFO' })
}
const expectedBundle = (() => {
  if (workspaceReview) return 'local.dsh.mobile.workspacecheck';
  if (productTest || firstUseTest) return 'local.dsh.mobile.offlineproduct';
  if (pairedProductTest) return 'local.dsh.mobile.pairedproductcheck';
  if (pairingFlowTest) return 'local.dsh.mobile.pairingflowcheck';
  if (pairingTest) return 'local.dsh.mobile.pairingcheck';
  if (cryptoTest) return 'local.dsh.mobile.cryptocheck';
  return networkTest ? 'local.dsh.mobile.netreplay' : 'local.dsh.mobile.lab';
})()
const feijianDevice = app.app.bundleName === 'com.devinngd.feijian' && (native === join(client, 'harmony') || /^--project=\.build[\\/]native-controls-device-rc2-\d+$/.test(projectArgs[0] ?? ''))
if (JSON.stringify(module.module.requestPermissions) !== JSON.stringify(expectedPermissions) || profile.app.signingConfigs.length !== 0
  || (app.app.bundleName !== expectedBundle && !workspaceCacheReview && !feijianDevice)) {
  throw new Error('Build accepts only the declared unsigned variants and their exact permissions.')
}
const scope = join(native, 'node_modules/@ohos')
await mkdir(scope, { recursive: true })
for (const name of ['hvigor', 'hvigor-ohos-plugin']) {
  const target = join(ide, 'tools/hvigor', name)
  const declared = JSON.parse(await readFile(join(target, 'package.json'), 'utf8'))
  const expected = name === 'hvigor' ? platform.hvigorVersion : platform.ohosPluginVersion
  if (declared.name !== '@ohos/' + name || declared.version !== expected) throw new Error('Installed Hvigor package version differs: ' + name)
  const link = join(scope, name)
  if (existsSync(link)) {
    if (await realpath(link) !== await realpath(target)) throw new Error('Existing package link points to a different toolchain: ' + name)
  } else await symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir')
}
const cache = join(client, (() => {
  if (controlDiagnosticsCandidate) return '.build/native-control-diagnostics-user';
  if (historyCandidate) return '.build/native-history-candidate-user';
  if (dataChannelOrderCandidate) return ".build/native-data-channel-order-user";
  if (dataChannelCandidate) return ".build/native-data-channel-user";
  if (renewalCandidate) return '.build/native-renewal-candidate-user';
  if (candidateMobile) return '.build/native-candidate-mobile-user';
  if (huksSignPurpose) return '.build/native-huks-sign-purpose-user';
  if (nativeUtilBinding) return '.build/native-util-binding-user';
  if (enrollmentParserDiagnostics) return '.build/native-enrollment-parser-user';
  if (enrollmentDiagnostics) return '.build/native-enrollment-diagnostics-user';
  if (identityPresence) return '.build/native-identity-presence-hvigor-user';
  if (firstUseWiring) return '.build/native-first-use-wiring-hvigor-user';
  if (firstUseTest) return '.build/native-first-use-hvigor-user';
  if (productTest) return '.build/native-offline-product-hvigor-user';
  if (pairedProductTest) return '.build/native-paired-product-hvigor-user';
  if (pairingFlowTest) return '.build/native-pairing-flow-hvigor-user';
  if (pairingTest) return '.build/native-pairing-hvigor-user';
  if (cryptoTest) return '.build/native-crypto-hvigor-user';
  return networkTest ? '.build/native-network-hvigor-user' : '.build/native-hvigor-user';
})())
const evidenceDir = join(client, 'evidence/native-build')
await mkdir(cache, { recursive: true })
await mkdir(evidenceDir, { recursive: true })
const startedAt = new Date().toISOString()
const label = startedAt.replaceAll(':', '-').replaceAll('.', '-')
const sourceHashes = async () => {
  const hashes = {}
  const collect = async directory => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const file = join(directory, entry.name)
      if (entry.isDirectory()) await collect(file)
      else hashes[file] = createHash('sha256').update(await readFile(file)).digest('hex')
    }
  }
  for (const directory of ['AppScope', 'entry/src']) await collect(join(native, directory))
  for (const file of ['platform.json', 'build-profile.json5', 'hvigorfile.ts', 'oh-package.json5', 'hvigor/hvigor-config.json5', 'entry/hvigorfile.ts', 'entry/build-profile.json5', 'entry/oh-package.json5']) {
    hashes[join(native, file)] = createHash('sha256').update(await readFile(join(native, file))).digest('hex')
  }
  return hashes
}
const inputs = await sourceHashes()
const args = [join(ide, 'tools/hvigor/hvigor/bin/hvigor.js'), '--mode', 'module', '-p', 'module=entry@default',
  '-p', 'product=default', '-p', 'buildMode=debug', '--no-daemon', '--type-check', 'assembleHap']
const env = { PATH: [join(ide, 'tools/node'), join(ide, 'jbr/bin'), join(ide, 'sdk/default/openharmony/toolchains'), process.env.SystemRoot + '/System32'].join(delimiter),
  SystemRoot: process.env.SystemRoot, windir: process.env.windir, ComSpec: process.env.ComSpec, PATHEXT: process.env.PATHEXT,
  TEMP: process.env.TEMP, TMP: process.env.TMP, USERPROFILE: process.env.USERPROFILE,
  HVIGOR_USER_HOME: cache, NODE_PATH: join(native, 'node_modules'), DEVECO_SDK_HOME: join(ide, 'sdk'), JAVA_HOME: join(ide, 'jbr') }
const child = spawn(join(ide, 'tools/node/node.exe'), args, { cwd: native, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
let output = ''
for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { const text = chunk.toString(); output += text; process.stdout.write(text) })
const code = await new Promise((accept, reject) => { child.on('error', reject); child.on('close', accept) })
const inputsUnchangedDuringBuild = JSON.stringify(inputs) === JSON.stringify(await sourceHashes())
// oxlint-disable-next-line no-control-regex -- Compiler ANSI escape sequences must be removed from retained text diagnostics.
const log = output.replace(/\u001b\[[0-9;]*m/g, '').trimEnd() + '\n'
await writeFile(join(evidenceDir, label + '.log'), log)
const packagePath = join(native, 'entry/build/default/outputs/default/entry-default-unsigned.hap')
let nativeJsImportAudit = { passed: false, records: [], failure: 'compile-not-successful' }
if (code === 0) {
  try { nativeJsImportAudit = await verifyNativeJsImports(native, (() => {
    if (firstUseTest || productTest) return ['ProductCore.js', 'PairedCore.js'];
    return pairedProductTest ? ['PairedCore.js'] : [];
  })()) }
  catch (error) { nativeJsImportAudit = { passed: false, records: [], failure: error.message }; console.error('Native JavaScript import audit failed: ' + error.message) }
}
let artifact = null
if (code === 0 && inputsUnchangedDuringBuild && nativeJsImportAudit.passed && existsSync(packagePath)) {
  artifact = { type: 'unsigned HAP', path: packagePath, bytes: (await stat(packagePath)).size,
    sha256: createHash('sha256').update(await readFile(packagePath)).digest('hex'), installableOnDeviceClaimed: false }
}
const evidence = { startedAt, completedAt: new Date().toISOString(), exitCode: code, cwd: native, executable: join(ide, 'tools/node/node.exe'), args,
  toolchain: { ide: product.version, sdk: sdk.version, api: Number(sdk.apiVersion), hvigor: platform.hvigorVersion, plugin: platform.ohosPluginVersion },
  sourceArkTsCompiled: code === 0 && inputsUnchangedDuringBuild && /CompileArkTS.*(?:Finished|UP-TO-DATE)|(?:Finished|UP-TO-DATE).*CompileArkTS/.test(log),
  sourceHashes: inputs, inputsUnchangedDuringBuild, nativeJsImportAudit,
  artifact, daemon: false, signingConfigs: [], requestPermissions: expectedPermissions, pairing: false, desktopConnection: false, networkTest,
  realModelCalls: 0, sessionUploads: 0, simulatorValidated: false, arkWebValidated: false, deviceValidated: false, controlDiagnosticsCandidate, historyCandidate, firstUseTest, identityPresence, enrollmentDiagnostics, enrollmentParserDiagnostics, nativeUtilBinding, huksSignPurpose, candidateMobile, cryptoTest, pairingTest, pairingFlowTest, nativeKeyOperationsExecuted: false,
  ideFirstStartDialogVerified: false }
await writeFile(join(evidenceDir, label + '.json'), JSON.stringify(evidence, null, 2) + '\n')
console.log(JSON.stringify({ evidence: 'evidence/native-build/' + label + '.json', exitCode: code, artifact }))
process.exitCode = code === 0 && artifact ? 0 : 1
