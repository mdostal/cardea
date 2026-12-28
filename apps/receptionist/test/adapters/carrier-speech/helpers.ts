// Shared setup for the carrier-speech tests: one runtime on a fake clock, one
// fake carrier connection and one scripted conversation. Test-only.
import type { ContactRef } from '@cardea/conversation';
import {
  type CarrierSpeechDeps,
  type CarrierSpeechRuntime,
  createCarrierSpeechRuntime,
} from '../../../src/adapters/voice-runtime/carrier-speech/runtime.js';
import type { RuntimeEvent } from '../../../src/contracts/index.js';
import { FakeRelayClient, settle } from '../../support/fake-relay.js';
import { createScriptedConversation, type FakeModel, fakeClock } from '../../support/scripted-conversation.js';

export const CONTACT: ContactRef = Object.freeze({ contactId: 'contact-fixture-1', assurance: 'claimed' });

export interface Warning {
  fields: Record<string, unknown>;
  msg: string;
}

export function rig(deps: Partial<CarrierSpeechDeps> = {}) {
  const time = fakeClock();
  const warnings: Warning[] = [];
  const runtime: CarrierSpeechRuntime = createCarrierSpeechRuntime({
    clock: time.clock,
    timers: time.timers,
    log: { warn: (fields, msg) => warnings.push({ fields, msg }) },
    ...deps,
  });
  let nextCall = 1;

  /** Places one call: binds a fake relay, attaches a scripted conversation and sends `setup`. */
  async function call(model: FakeModel) {
    const sessionId = `call-${nextCall++}`;
    const relay = new FakeRelayClient();
    const conversation = createScriptedConversation(model, sessionId);
    const events: RuntimeEvent[] = [];
    runtime.bindSocket(sessionId, relay.socket);
    await runtime.attach({ sessionId, contact: CONTACT, conversation, onEvent: (event) => events.push(event) });
    relay.setup();
    await settle();
    return { sessionId, relay, conversation, events, session: runtime.session(sessionId) };
  }

  return { runtime, time, warnings, call };
}
