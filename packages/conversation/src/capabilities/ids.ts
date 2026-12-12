// Capability ids the engine declares (D30 to D32). The application declares
// its own on top (`channel`, `numbers`, `voice_runtime`, `calendar`,
// `email`); the earlier ids `calls` and `meetings` do not exist.

/** The five capabilities the conversation engine owns. */
export const ENGINE_CAPABILITY_IDS = Object.freeze(['secrets', 'memory', 'llm', 'stt', 'tts'] as const);

/** One of the engine's own capability ids. */
export type EngineCapabilityId = (typeof ENGINE_CAPABILITY_IDS)[number];
