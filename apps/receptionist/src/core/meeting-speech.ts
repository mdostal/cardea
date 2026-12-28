// The CLI loads this service only when Meet has a configured LiveKit speech provider: OpenAI with its key,
// or a speech server of your own, whose key may be absent (PANT-3460).
// The adapter and its settings schema are fixed at build time.
import type { Secret } from '@cardea/conversation';
import { LiveKitSettingsSchema } from '../adapters/voice-runtime/livekit/descriptor.js';
import { meetingStt } from '../adapters/voice-runtime/livekit/worker.js';
import type { StreamingStt } from '../contracts/meeting.js';

export function meetingSpeech(key: Secret | undefined, settings: unknown): StreamingStt {
  return meetingStt(key, LiveKitSettingsSchema.parse(settings ?? {}));
}
