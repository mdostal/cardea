// Test helpers for engine consumers: test-only adapters and fakes. The
// conformance harness lands here in f4-conformance-testing.
export {
  type DrainingInstance,
  type DrainingSession,
  drainingAdapter,
  failingAdapter,
  type SecretBearingInstance,
  type SecretCall,
  secretBearingAdapter,
  spySecrets,
  TOY_CAPABILITY,
  testScope,
  toyAdapter,
} from './test-adapters.js';
