/** Keep the archived shell's Cordis context and Loader on the same runtime as its plugins. */
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

/** @returns resolution overrides for the two rc.2 shell fixtures. */
export function rc2Aliases() {
  const directory = resolve('.build/rc2-hostfix')
  const require = createRequire(resolve(directory, 'apps/cli/package.json'))
  const paths = ['@deepseek-ai/cordis', '@deepseek-ai/cordis-plugin-loader', '@deepseek-ai/cordis-plugin-include']
    .map(name => ({ name, path: require.resolve(name).replaceAll('\\', '/') }))
  paths.push({ name: '../../../apps/web/tests/scaffold.ts', path: resolve(directory, 'apps/web/tests/scaffold.ts').replaceAll('\\', '/') })
  return paths
}
