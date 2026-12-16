// The CLI loads this service only when Meet has a configured LiveKit speech key.
// The adapter and its settings schema are fixed at build time.
import type { Secret } from '@cardea/conversation';
import { LiveKitSettingsSchema } from '../adapters/voice-runtime/livekit/descriptor.js';
import { meetingStt } from '../adapters/voice-runtime/livekit/worker.js';
import type { StreamingStt } from '../contracts/meeting.js';

export function meetingSpeech(key: Secret, settings: unknown): StreamingStt {
  return meetingStt(key, LiveKitSettingsSchema.parse(settings ?? {}));
}
