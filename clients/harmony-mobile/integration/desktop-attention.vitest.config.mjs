/** Selected offline desktop attention tests; the full integration set stays with the base config. */
import base from './vitest.config.mjs'
export default { ...base, cacheDir: base.cacheDir + '-attention', test: { ...base.test, include: ['clients/harmony-mobile/integration/desktop-attention.spec.ts'] } }
