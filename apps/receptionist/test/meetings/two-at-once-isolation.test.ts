// S10.17 — Two receptionists with distinct knowledge levels answer questions concurrently in two
// meetings; each reads only its own assigned knowledge levels (D10, D58).
import type { ContentPart, TtsAdapter } from '@cardea/conversation';
import type { BrowserContext } from 'playwright-core';
import { describe, expect, it, vi } from 'vitest';
import { googleMeet } from '../../src/adapters/channel/meet-browser/google-meet.js';
import { createMeetBrowserJoiner } from '../../src/adapters/channel/meet-browser/joiner.js';
import { snapshot } from '../../src/adapters/channel/meet-browser/meet-page.js';
import { createAnswersProvider } from '../../src/answers/provider.js';
import { DEFAULT_ANSWER_RULES } from '../../src/answers/rules.js';
import type { ConversationHost, LiveConversation } from '../../src/contracts/channel.js';
import type { CallOutcome } from '../../src/contracts/outcome.js';
import type { ConversationEventBus } from '../../src/events/bus.js';
import { defaults as defaultKnowledgeLevels } from '../../src/knowledge/catalogue.js';
import { levelSearchFor, publicKnowledgeFor } from '../../src/knowledge/public-knowledge.js';
import { createMeetingRunner } from '../../src/meetings/runner.js';
import { createMeetingStore } from '../../src/meetings/store.js';
import { defaultSettings } from '../../src/settings/presets.js';
import { readSettings } from '../../src/settings/service.js';
import type { ReceptionistStore } from '../../src/store/receptionist-store.js';
import type { Slug } from '../../src/store/slug.js';
import { homeWith } from '../calls-store/fixtures.js';
import { builtinMemoryOf } from '../knowledge/support.js';
import { meetingClock, settle } from './rig.js';

const ALPHA_FACT = 'Alpha briefing: quarterly audit opens Monday at nine.';
const BETA_FACT = 'Beta briefing: product launch keynote is Thursday at two.';
const PRIVATE_SECRET = 'Internal-only merger timeline: confidential.';
const QUESTION = 'Tell me about the briefing and timeline?';

async function configureReceptionist(store: ReceptionistStore, levels: string[]) {
  const document = {
    ...defaultSettings('full'),
    level: 'responding',
    knowledge: { levels },
    response_rules: {
      version: 1,
      may_respond: true,
      answers: { ...DEFAULT_ANSWER_RULES },
    },
  };
  await store.run(
    `insert into settings (singleton, document, updated_at) values (1, ?, '2026-12-15T00:00:00.000Z')
     on conflict (singleton) do update set document = excluded.document`,
    [JSON.stringify(document)],
  );
}

function createMeetingHarness(opts: {
  id: string;
  scopeDir: string;
  meetingLink: string;
  guestSpeaker: string;
  guestLine: string;
}) {
  const clock = meetingClock();
  const spoken: string[] = [];
  const voice: TtsAdapter = {
    id: `fake-tts-${opts.id}`,
    formats: ['wav'],
    maxChars: 4000,
    async speak({ text }) {
      spoken.push(text);
      return { audio: Buffer.from(text), format: 'wav' };
    },
  };
  const close = vi.fn(async () => {});
  const locator = (name: RegExp) => ({
    first() {
      return this;
    },
    or() {
      return this;
    },
    async isVisible() {
      return ['Leave call', 'Join now', 'Turn on captions'].some((x) => name.test(x));
    },
    async click() {},
    async innerText() {
      return 'Join now';
    },
    async waitFor() {},
  });
  const page = {
    getByRole: (_: string, o: { name: RegExp }) => locator(o.name),
    getByText: locator,
    addInitScript: vi.fn(),
    goto: vi.fn(),
    url: () => opts.meetingLink,
    async evaluate(fn: unknown) {
      if (fn === snapshot) {
        return {
          count: 2,
          captions: [{ id: 1, speaker: opts.guestSpeaker, text: opts.guestLine }],
        };
      }
      return true;
    },
  };
  const open = vi.fn(async () => ({ close, newPage: async () => page }) as unknown as BrowserContext);
  const meet = googleMeet(opts.scopeDir, async () => voice, clock, open);
  const joiner = createMeetBrowserJoiner({ botUrl: 'http://127.0.0.1:8765', clock, meet });
  return { clock, spoken, close, joiner };
}

describe('S10.17: concurrent meeting knowledge-level isolation (D10, D58)', () => {
  it('each receptionist reads only its own assigned knowledge levels while answering concurrently', async () => {
    const install = await homeWith(['alpha', 'beta']);
    const storeAlpha = await install.stores.get(install.slugs.alpha as Slug);
    const storeBeta = await install.stores.get(install.slugs.beta as Slug);

    // Define two distinct sayable knowledge levels in the install catalogue.
    const customLevels = [
      ...defaultKnowledgeLevels,
      { id: 'alpha-brief', name: 'Alpha briefing', kind: 'sayable', per_contact: false },
      { id: 'beta-brief', name: 'Beta briefing', kind: 'sayable', per_contact: false },
    ];
    await install.registry.setInstallSetting('knowledge_levels', JSON.stringify(customLevels), { surface: 'cli' });

    // Grant alpha ONLY alpha-brief, and beta ONLY beta-brief.
    await configureReceptionist(storeAlpha, ['alpha-brief']);
    await configureReceptionist(storeBeta, ['beta-brief']);

    // Populate knowledge entries across both stores, including an ungranted private secret.
    const memAlpha = await builtinMemoryOf(storeAlpha, 'alpha');
    const memBeta = await builtinMemoryOf(storeBeta, 'beta');
    await memAlpha.graph?.('operator').upsertNode({
      id: 'kn-alpha-brief',
      kind: 'info',
      title: 'Alpha Briefing',
      body: ALPHA_FACT,
      visibility: 'private',
      props: { level: 'alpha-brief' },
    });
    await memAlpha.graph?.('operator').upsertNode({
      id: 'kn-ungranted-secret',
      kind: 'info',
      title: 'Merger Timeline',
      body: PRIVATE_SECRET,
      visibility: 'private',
      props: { level: 'private' },
    });
    await memBeta.graph?.('operator').upsertNode({
      id: 'kn-beta-brief',
      kind: 'info',
      title: 'Beta Briefing',
      body: BETA_FACT,
      visibility: 'private',
      props: { level: 'beta-brief' },
    });

    // Direct public reader check: each sees only its own granted level.
    const alphaPublic = await publicKnowledgeFor(storeAlpha).list();
    const betaPublic = await publicKnowledgeFor(storeBeta).list();
    expect(alphaPublic.map((e) => e.body)).toEqual([ALPHA_FACT]);
    expect(betaPublic.map((e) => e.body)).toEqual([BETA_FACT]);

    const providerAlpha = createAnswersProvider({
      publicKnowledge: publicKnowledgeFor(storeAlpha),
      levelSearch: levelSearchFor(storeAlpha, 'guests'),
      settings: async () => (await readSettings(storeAlpha)).document,
    });
    const providerBeta = createAnswersProvider({
      publicKnowledge: publicKnowledgeFor(storeBeta),
      levelSearch: levelSearchFor(storeBeta, 'guests'),
      settings: async () => (await readSettings(storeBeta)).document,
    });

    const alphaContexts: (readonly ContentPart[])[] = [];
    const betaContexts: (readonly ContentPart[])[] = [];

    const makeAnsweringHost = (
      slug: string,
      openingLine: string,
      provider: ReturnType<typeof createAnswersProvider>,
      recorded: (readonly ContentPart[])[],
    ): ConversationHost => ({
      async begin(): Promise<LiveConversation> {
        const abort = new AbortController();
        return {
          sessionId: `sess-${slug}`,
          signal: abort.signal,
          openingLine,
          tick: () => undefined,
          outcome: () => undefined,
          async *handler(turn) {
            const parts = await provider.context(turn);
            recorded.push(parts);
            const knowledgeText = parts
              .map((p) => (p.type === 'text' ? p.text : ''))
              .join(' ')
              .trim();
            yield {
              type: 'reply',
              reply: {
                sessionId: `sess-${slug}`,
                parts: [
                  {
                    type: 'text',
                    text: knowledgeText || 'I do not have that information.',
                    origin: 'system_notice',
                  },
                ],
              },
            };
          },
          async finish() {
            return {} as CallOutcome;
          },
        };
      },
    });

    const bus: Pick<ConversationEventBus, 'publishMeeting' | 'subscribe'> = {
      subscribe: () => () => {},
      publishMeeting(e) {
        return { ...e, seq: 1, at: new Date().toISOString() };
      },
    };

    const nowMs = Date.parse('2026-12-15T15:00:00.000Z');
    const startsAt = new Date(nowMs).toISOString();
    const endsAt = new Date(nowMs + 30 * 60_000).toISOString();
    const mStoreAlpha = createMeetingStore(storeAlpha, () => nowMs);
    const mStoreBeta = createMeetingStore(storeBeta, () => nowMs);

    const { id: alphaMeetingId } = await mStoreAlpha.put(
      {
        origin: 'operator',
        eventUid: 'alpha-iso@example.com',
        originalStart: startsAt,
        sequence: 0,
        startsAt,
        endsAt,
        platform: 'google_meet',
        target: { link: 'https://meet.google.com/aaa-bbbb-ccc' },
      },
      () => ({ act: 'join', reason: 'operator' }),
    );
    const { id: betaMeetingId } = await mStoreBeta.put(
      {
        origin: 'operator',
        eventUid: 'beta-iso@example.com',
        originalStart: startsAt,
        sequence: 0,
        startsAt,
        endsAt,
        platform: 'google_meet',
        target: { link: 'https://meet.google.com/ddd-eeee-fff' },
      },
      () => ({ act: 'join', reason: 'operator' }),
    );

    const hAlpha = createMeetingHarness({
      id: 'alpha',
      scopeDir: `${install.home}/receptionists/alpha/adapters/channel.meet-browser`,
      meetingLink: 'https://meet.google.com/aaa-bbbb-ccc',
      guestSpeaker: 'Guest One',
      guestLine: QUESTION,
    });
    const hBeta = createMeetingHarness({
      id: 'beta',
      scopeDir: `${install.home}/receptionists/beta/adapters/channel.meet-browser`,
      meetingLink: 'https://meet.google.com/ddd-eeee-fff',
      guestSpeaker: 'Guest Two',
      guestLine: QUESTION,
    });

    const runnerAlpha = createMeetingRunner({
      scopeId: 'alpha',
      receptionistName: 'Alpha',
      answersFor: 'Example Co',
      displayName: 'Alpha (AI assistant)',
      openingLine: 'Hello from Alpha.',
      salt: 'salt-alpha-17',
      joiners: [{ id: 'channel.meet-browser', joiner: hAlpha.joiner }],
      clock: hAlpha.clock,
      store: mStoreAlpha,
      host: makeAnsweringHost('alpha', 'Hello from Alpha.', providerAlpha, alphaContexts),
      events: bus,
    });
    const runnerBeta = createMeetingRunner({
      scopeId: 'beta',
      receptionistName: 'Beta',
      answersFor: 'Example Co',
      displayName: 'Beta (AI assistant)',
      openingLine: 'Hello from Beta.',
      salt: 'salt-beta-17',
      joiners: [{ id: 'channel.meet-browser', joiner: hBeta.joiner }],
      clock: hBeta.clock,
      store: mStoreBeta,
      host: makeAnsweringHost('beta', 'Hello from Beta.', providerBeta, betaContexts),
      events: bus,
    });

    const runAlpha = runnerAlpha.start({
      meetingId: alphaMeetingId,
      source: { eventUid: 'alpha-iso@example.com' },
      target: { platform: 'google_meet', link: 'https://meet.google.com/aaa-bbbb-ccc' },
    });
    const runBeta = runnerBeta.start({
      meetingId: betaMeetingId,
      source: { eventUid: 'beta-iso@example.com' },
      target: { platform: 'google_meet', link: 'https://meet.google.com/ddd-eeee-fff' },
    });

    await settle();

    for (let n = 0; n < 10 && (hAlpha.spoken.length < 2 || hBeta.spoken.length < 2); n++) {
      hAlpha.clock.elapse(200);
      hBeta.clock.elapse(200);
      await settle();
    }

    // Alpha saw and spoke ONLY alpha_brief; never beta_brief or private.
    expect(alphaContexts).toHaveLength(1);
    const alphaCtxText = JSON.stringify(alphaContexts);
    expect(alphaCtxText).toContain(ALPHA_FACT);
    expect(alphaCtxText).not.toContain(BETA_FACT);
    expect(alphaCtxText).not.toContain(PRIVATE_SECRET);
    expect(hAlpha.spoken[1]).toContain(ALPHA_FACT);
    expect(hAlpha.spoken[1]).not.toContain(BETA_FACT);
    expect(hAlpha.spoken[1]).not.toContain(PRIVATE_SECRET);

    // Beta saw and spoke ONLY beta_brief; never alpha_brief or private.
    expect(betaContexts).toHaveLength(1);
    const betaCtxText = JSON.stringify(betaContexts);
    expect(betaCtxText).toContain(BETA_FACT);
    expect(betaCtxText).not.toContain(ALPHA_FACT);
    expect(betaCtxText).not.toContain(PRIVATE_SECRET);
    expect(hBeta.spoken[1]).toContain(BETA_FACT);
    expect(hBeta.spoken[1]).not.toContain(ALPHA_FACT);
    expect(hBeta.spoken[1]).not.toContain(PRIVATE_SECRET);

    await Promise.all([runAlpha.leave('operator'), runBeta.leave('operator')]);
    await Promise.all([hAlpha.joiner.dispose(), hBeta.joiner.dispose()]);
    expect(hAlpha.close).toHaveBeenCalledTimes(1);
    expect(hBeta.close).toHaveBeenCalledTimes(1);
  });
});
