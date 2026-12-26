/** Copy only app source/build descriptors into one unsigned INTERNET-only compile target. No signing/install or emulator mapping. */
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
if (process.argv.length > 3 || process.argv.slice(2).some(value => !['--first-use-wiring', '--identity-presence', '--enrollment-diagnostics', '--enrollment-parser-diagnostics', '--native-util-binding', '--huks-sign-purpose'].includes(value))) throw new Error('Select one declared first-use compile variant.')
const source = resolve('harmony'), target = resolve((() => {
  if (process.argv.includes('--huks-sign-purpose')) return '.build/native-huks-sign-purpose-project';
  if (process.argv.includes('--native-util-binding')) return '.build/native-util-binding-project';
  if (process.argv.includes('--enrollment-parser-diagnostics')) return '.build/native-enrollment-parser-project';
  if (process.argv.includes('--enrollment-diagnostics')) return '.build/native-enrollment-diagnostics-project';
  if (process.argv.includes('--identity-presence')) return '.build/native-identity-presence-project';
  return process.argv.includes('--first-use-wiring') ? '.build/native-first-use-wiring-project' : '.build/native-first-use-project';
})()); await mkdir(target, { recursive: true })
for (const directory of ['AppScope', 'entry/src', 'hvigor']) await cp(join(source, directory), join(target, directory), { recursive: true, dereference: false })
for (const file of ['platform.json', 'build-profile.json5', 'hvigorfile.ts', 'oh-package.json5', 'entry/hvigorfile.ts', 'entry/build-profile.json5', 'entry/oh-package.json5']) { await mkdir(resolve(target, file, '..'), { recursive: true }); await writeFile(join(target, file), await readFile(join(source, file))) }
const path = join(target, 'AppScope/app.json5'), app = JSON.parse(await readFile(path, 'utf8')); app.app.bundleName = 'local.dsh.mobile.offlineproduct'; await writeFile(path, JSON.stringify(app, null, 2) + '\n'); console.log('PASS: one isolated default-disabled unsigned product compile target')
