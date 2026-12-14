// Test-only channel helper that presents a phone ContactRef with caller-chosen assurance
// (`claimed` or `carrier_attested`), derived through `contactIdFor`. No production code path
// can set assurance from a test flag.
import type { ContactRef, Turn } from '@cardea/conversation';
import type { HostedConversationHost } from '../../src/channels/host.js';
import { contactIdFor } from '../../src/knowledge/contact-id.js';

export function phoneTestContact(salt: string, phone: string, assurance: ContactRef['assurance']): ContactRef {
  return Object.freeze({
    contactId: contactIdFor(salt, 'phone', phone),
    assurance,
  });
}

export async function runPhoneTurn(
  host: HostedConversationHost,
  contact: ContactRef,
  callerText: string,
): Promise<{ said: string; sessionId: string }> {
  const live = await host.begin({
    channelSessionRef: `test-phone-${Date.now()}`,
    contact,
  });
  const turn: Turn = {
    sessionId: live.sessionId,
    contact,
    modality: 'audio',
    parts: [{ type: 'text', text: callerText, origin: 'party' }],
  };
  let said = '';
  for await (const event of live.handler(turn, live.signal)) {
    if (event.type === 'reply') {
      said += event.reply.parts.map((part) => (part.type === 'text' ? part.text : '')).join('');
    }
  }
  await live.finish({ how: 'hangup' } as never);
  return { said, sessionId: live.sessionId };
}
