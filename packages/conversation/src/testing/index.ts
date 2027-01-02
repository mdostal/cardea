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
  type MemoryExpect,
  type MemoryFixture,
  type MemoryMatchers,
  type MemorySamples,
  type MemorySession,
  memoryConformance,
  memoryFixture,
  memoryUnderTest,
} from './memory-conformance.js';
export { createTestMemory, memoryTestAdapter } from './memory-test-adapter.js';
export {
  type SpeakerRecord,
  type SpeakerRun,
  type SpeakerStep,
  scriptedSpeaker,
} from './scripted-speaker.js';
export { createInMemoryStorage, type InMemoryStorage } from './storage.js';
export { sttConformance } from './stt-conformance.js';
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
export { ttsConformance } from './tts-conformance.js';
export { writingLlm } from './writing-llm.js';
