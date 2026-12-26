/** Run the pinned Electron distribution alongside its writable Windows test profile. */
import { cp } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, dirname, join } from 'node:path'

/**
 * Keep Electron writes inside the fixture even on hosts with per-directory write restrictions.
 * @param root - temporary tree owned and cleaned by the test.
 * @returns Absolute path to the copied Electron executable.
 */
export async function stageWindowsElectron(root: string): Promise<string> {
  const executable = createRequire(import.meta.url)('electron') as string
  const destination = join(root, 'electron')
  await cp(dirname(executable), destination, { recursive: true, errorOnExist: true, force: false })
  return join(destination, basename(executable))
}
