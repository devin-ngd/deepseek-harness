/** Selected offline push registration tests; the full integration set stays with the base config. */
import base from './vitest.config.mjs'
export default { ...base, cacheDir: base.cacheDir + '-push', test: { ...base.test, include: ['clients/harmony-mobile/integration/device-push-registration.spec.ts'] } }
