// Test helpers for engine consumers: test-only adapters, fakes and guard pipeline.
// Imports no test framework.

export {
  type AdapterUnderTest,
  type ConformanceRunner,
  type ConformanceSuite,
  defineConformance,
  type Harness,
  type HarnessExpect,
} from './conformance.js';
export { type GuardPipelineOptions, guardPipeline } from './guard-pipeline.js';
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
