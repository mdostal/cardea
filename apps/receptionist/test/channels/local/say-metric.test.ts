// Story metric (ui-talk-page): `talk.say_to_reply_event_ms`, the median time from a `talk.say` call to
// its `reply.spoken` event on the bus, over 50 scripted turns. The median is printed for the PR; the
// test fails only far above it, unless CARDEA_METRIC_STRICT=1.
import { describe, expect, it } from 'vitest';
import { LOCAL_CHANNEL_ID, LOCAL_TALK_LIMITS } from '../../../src/channels/local/adapter.js';
import { createLocalTalk } from '../../../src/channels/local/service.js';
import { parseConvoScript } from '../../../src/channels/scripted.js';
import type { HomePath } from '../../../src/home/resolve.js';
import { createOperationContext } from '../../../src/operations/context.js';
import { operations } from '../../../src/operations/index.js';
import type { OperationServices } from '../../../src/operations/types.js';
import { fakeClock } from '../../support/scripted-conversation.js';
import { eventedHost, SALT, SCOPE_ID } from './support.js';

const TURNS = 50;
const home = '/nonexistent/cardea-home' as HomePath;

describe('talk.say to reply event (metric)', () => {
  it('median over 50 scripted turns', async () => {
    const script = parseConvoScript(
      JSON.stringify({
        name: 'fifty turns',
        caller: Array.from({ length: TURNS }, (_, i) => `Question number ${i + 1} about the delivery.`),
        model: Array.from({ length: TURNS }, (_, i) => ({ say: `Answer number ${i + 1}, noted.`, action: null })),
        expect: { outcome: 'ended' },
      }),
    );
    const local = eventedHost(script, LOCAL_CHANNEL_ID, undefined, { ...LOCAL_TALK_LIMITS, maxTurns: TURNS + 10 });
    const spokenAt = new Map<number, number>();
    local.bus.subscribe({ scopeId: SCOPE_ID }, (event) => {
      if (event.type === 'reply.spoken') spokenAt.set((event.data as { turn: number }).turn, performance.now());
    });
    const talk = createLocalTalk({
      timers: fakeClock().timers,
      receptionist: async () => ({ host: local.host, salt: SALT, labelOf: () => undefined, voiceConfigured: false }),
    });
    const services = { talk } as unknown as OperationServices;
    const ctx = createOperationContext({ home, via: 'api', services, scopes: ['write'] });

    const started = (await operations.invoke(ctx, 'talk.start', { slug: 'studio', caller_label: 'metric tester' })) as {
      session_id: string;
    };
    const opening = spokenAt.size;
    const times: number[] = [];
    for (let i = 0; i < TURNS; i++) {
      const before = performance.now();
      const said = (await operations.invoke(ctx, 'talk.say', {
        session_id: started.session_id,
        text: script.caller[i] as string,
      })) as { outcome: unknown };
      expect(said.outcome).toBeNull();
      const at = spokenAt.get(opening + i + 1);
      expect(at, `reply event for turn ${i + 1}`).toBeDefined();
      times.push((at as number) - before);
    }
    await operations.invoke(ctx, 'talk.end', { session_id: started.session_id });
    talk.dispose();

    times.sort((a, b) => a - b);
    const median = ((times[TURNS / 2 - 1] ?? 0) + (times[TURNS / 2] ?? 0)) / 2;
    console.log(`talk.say_to_reply_event_ms median over ${TURNS} scripted turns: ${median.toFixed(2)} ms`);
    expect(median).toBeLessThan(process.env.CARDEA_METRIC_STRICT === '1' ? 50 : 500);
  });
});
