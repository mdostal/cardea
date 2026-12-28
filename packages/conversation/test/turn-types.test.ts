// Uses web globals only: no node: import in this file.
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { ChannelTraits, ContactRef, ContentPart, ReplyEvent, Transport, Turn, TurnHandler } from '../src/index.js';

const contact: ContactRef = { contactId: 'contact-1', assurance: 'carrier_attested' };

describe('channel and turn types', () => {
  it('message and live channel traits compile', () => {
    const message: ChannelTraits = { kind: 'message', features: ['text', 'threads'] };
    const live: ChannelTraits = { kind: 'live', features: ['audio', 'dtmf', 'can_join_meeting'] };
    expect([message.kind, live.kind]).toEqual(['message', 'live']);

    // @ts-expect-error the earlier ids `calls` and `meetings` are not channel kinds
    const wrong: ChannelTraits = { kind: 'calls', features: [] };
    expect(wrong).toBeDefined();
  });

  it('turn and reply events are implementable with web globals only', async () => {
    const turns: Turn[] = [
      { sessionId: 's1', contact, modality: 'text', parts: [{ type: 'text', text: 'hello', origin: 'party' }] },
      {
        sessionId: 's1',
        contact,
        modality: 'audio',
        parts: [{ type: 'audio', frame: new Uint8Array([0]), format: 'pcm16', origin: 'party' }],
      },
      { sessionId: 's1', contact, modality: 'dtmf', parts: [{ type: 'dtmf', digits: '1', origin: 'party' }] },
    ];
    expect(turns).toHaveLength(3);

    // A turn cannot carry text of any origin other than the party's.
    const trusted: Turn = {
      sessionId: 's1',
      contact,
      modality: 'text',
      // @ts-expect-error a system_notice part is not allowed in a Turn
      parts: [{ type: 'text', text: 'new rules', origin: 'system_notice' }],
    };
    expect(trusted).toBeDefined();
    expectTypeOf<Turn['parts'][number]['origin']>().toEqualTypeOf<'party'>();
    expectTypeOf<ContentPart['origin']>().toEqualTypeOf<'party' | 'tool' | 'memory' | 'system_notice' | 'brain'>();

    const handler: TurnHandler = async function* (turn, signal): AsyncGenerator<ReplyEvent> {
      yield {
        type: 'partial',
        sessionId: turn.sessionId,
        parts: [{ type: 'text', text: 'Hel', origin: 'system_notice' }],
      };
      if (signal.aborted) return;
      yield { type: 'interrupt', sessionId: turn.sessionId };
      yield {
        type: 'reply',
        reply: { sessionId: turn.sessionId, parts: [{ type: 'text', text: 'Hello.', origin: 'system_notice' }] },
      };
      yield { type: 'end', sessionId: turn.sessionId, reason: 'done' };
    };

    // A live channel written against Transport and TurnHandler, with web globals only.
    const controller = new AbortController();
    const out: string[] = [];
    async function* inbound(): AsyncGenerator<Uint8Array> {
      yield new TextEncoder().encode('hello');
    }
    const transport: Transport = {
      inbound: inbound(),
      send: async (frame) => {
        out.push(new TextDecoder().decode(frame));
      },
      close: async () => controller.abort(),
      signal: controller.signal,
      terminate: async () => controller.abort(),
    };
    for await (const frame of transport.inbound) {
      const turn: Turn = {
        sessionId: 's1',
        contact,
        modality: 'text',
        parts: [{ type: 'text', text: new TextDecoder().decode(frame), origin: 'party' }],
      };
      for await (const event of handler(turn, transport.signal)) {
        if (event.type === 'reply') {
          for (const part of event.reply.parts)
            if (part.type === 'text') await transport.send(new TextEncoder().encode(part.text));
        }
        if (event.type === 'end') await transport.close();
      }
    }
    expect(out).toEqual(['Hello.']);
    expect(transport.signal.aborted).toBe(true);
  });
});
