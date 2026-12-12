/** Selected offline desktop notifier tests; the full integration set stays with the base config. */
import base from './vitest.config.mjs'
export default { ...base, cacheDir: base.cacheDir + '-notifier', test: { ...base.test, include: ['clients/harmony-mobile/integration/desktop-notifier.spec.ts'] } }
