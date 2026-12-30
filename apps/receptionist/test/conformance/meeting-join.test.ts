// J3.01, J3.02, J3.08, J3.41: the meeting-join conformance suite runs against every subject file under
// `meeting-joiners/` (a joiner story adds one file there and edits nothing here); the joiner id list
// and the created instances agree; abort and leave are safe to repeat.
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as vitest from 'vitest';
import { describe, expect, it } from 'vitest';
import { ADAPTERS } from '../../src/adapters/index.js';
import { scriptedTextChannel } from '../../src/channels/text/scripted.js';
import { checkJoinerDeclaration, MEETING_JOINER_IDS } from '../../src/meetings/joiner-ids.js';
import { WAY_ABILITIES } from '../../src/meetings/way-in.js';
import { scriptedJoiner } from '../support/scripted-joiner.js';
import { MEETING_JOIN_CASES, type MeetingJoinSubjectFile, meetingJoinConformance } from './meeting-join.suite.js';

const dir = join(dirname(fileURLToPath(import.meta.url)), 'meeting-joiners');
const SUBJECTS: MeetingJoinSubjectFile[] = [];
for (const file of readdirSync(dir)
  .filter((name) => name.endsWith('.ts'))
  .sort()) {
  const loaded = (await import(join(dir, file))) as { subject: MeetingJoinSubjectFile };
  SUBJECTS.push(loaded.subject);
}

for (const subject of SUBJECTS) meetingJoinConformance(subject, vitest);

/** Runs the suite against one subject outside vitest: the names it registered and the ones that failed. */
async function runSuite(subject: MeetingJoinSubjectFile): Promise<{ names: string[]; failed: string[] }> {
  const tests: { name: string; fn: () => unknown }[] = [];
  meetingJoinConformance(subject, {
    describe: (_name, fn) => fn(),
    it: (name, fn) => void tests.push({ name, fn }),
    expect: vitest.expect,
  });
  const failed: string[] = [];
  for (const test of tests) {
    try {
      await test.fn();
    } catch {
      failed.push(test.name);
    }
  }
  return { names: tests.map((t) => t.name), failed };
}

/** A channel instance with what the check reads. */
const instance = (features: string[], methods: string[]) => ({
  traits: { kind: 'live', features },
  ...Object.fromEntries(methods.map((name) => [name, () => {}])),
});

/** The fields of the engine's adapter descriptor, as they were before this epic. */
const DESCRIPTOR_FIELDS = new Set([
  'descriptorVersion',
  'id',
  'capability',
  'channelKind',
  'identity',
  'title',
  'summary',
  'firstParty',
  'needsStorage',
  'routes',
  'settingsVersion',
  'settingsSchema',
  'secrets',
  'wizardSteps',
  'doctor',
  'create',
  // A speech adapter's documented voices (PANT-2918, adapters/tts/voices.ts).
  'voices',
  // A speech provider's list of the account's own voices (PANT-3533, adapters/tts/voices.ts).
  'accountVoices',
  // How to get the provider's keys, step by step, with a live check (PANT-3360, wizard-types.ts).
  'guide',
  'usdPerMinute',
  // What a phone agent says about itself before it is chosen: price, who hears the audio (PANT-3646, contracts/phone-agent.ts).
  'phoneAgentFacts',
]);

describe('meeting join conformance (J3)', () => {
  it('declared and implemented agree', async () => {
    const ids = ['channel.meeting-listed'];
    // On the list without the feature, or without a method: the check fails and names the adapter.
    const noFeature = checkJoinerDeclaration('channel.meeting-listed', instance([], ['canJoin', 'join', 'leave']), ids);
    expect(noFeature).toHaveLength(1);
    expect(noFeature[0]).toMatch(/^channel\.meeting-listed: .*can_join_meeting/);
    const noLeave = checkJoinerDeclaration(
      'channel.meeting-listed',
      instance(['can_join_meeting'], ['canJoin', 'join']),
      ids,
    );
    expect(noLeave).toEqual([expect.stringMatching(/^channel\.meeting-listed: .* leave$/)]);
    // Off the list with the feature or the methods: the check fails and names the adapter.
    expect(checkJoinerDeclaration('channel.other', instance(['can_join_meeting'], []), ids)).toEqual([
      expect.stringMatching(/^channel\.other: declares can_join_meeting/),
    ]);
    expect(checkJoinerDeclaration('channel.other', instance([], ['join']), ids)).toEqual([
      expect.stringMatching(/^channel\.other: has join/),
    ]);
    // The scripted joiner, declared as a channel instance, passes.
    const joiner = scriptedJoiner({ id: 'channel.meeting-listed' });
    expect(
      checkJoinerDeclaration(
        'channel.meeting-listed',
        { traits: { kind: 'live', features: ['can_join_meeting'] }, ...joiner },
        ids,
      ),
    ).toEqual([]);
    // The shipped joiners are on the list, and the text channels agree with it.
    expect(MEETING_JOINER_IDS).toContain('channel.phone-twilio');
    const { parts } = scriptedTextChannel();
    expect(checkJoinerDeclaration('channel.text-scripted', parts)).toEqual([]);
    await parts.dispose();
    // No adapter descriptor has a new field.
    for (const descriptor of ADAPTERS) {
      for (const key of Object.keys(descriptor))
        expect(DESCRIPTOR_FIELDS.has(key), `${descriptor.id}.${key}`).toBe(true);
    }
  });

  it('scripted joiner passes the suite', async () => {
    const ids = SUBJECTS.map((s) => s.id);
    expect(ids).toEqual(expect.arrayContaining(['channel.meeting-scripted', 'channel.meeting-scripted-dial']));
    for (const subject of SUBJECTS) {
      const { names, failed } = await runSuite(subject);
      expect(failed, subject.id).toEqual([]);
      // The cases for an ability run only when it is declared.
      expect(names.includes(MEETING_JOIN_CASES.wait), subject.id).toBe(subject.abilities.can_wait);
      expect(names.includes(MEETING_JOIN_CASES.speakers), subject.id).toBe(subject.abilities.labels_speakers);
      expect(names.includes(MEETING_JOIN_CASES.participants), subject.id).toBe(subject.abilities.reports_participants);
    }
    // A joiner whose result carries the platform's text fails the text case.
    const leaky: MeetingJoinSubjectFile = {
      ...(SUBJECTS[0] as MeetingJoinSubjectFile),
      id: 'channel.meeting-leaky',
      async create() {
        const s = await (SUBJECTS[0] as MeetingJoinSubjectFile).create();
        const join = s.joiner.join.bind(s.joiner);
        return {
          ...s,
          joiner: {
            ...s.joiner,
            join: async (req) => {
              const result = await join(req);
              return result.state === 'joined' ? result : ({ ...result, message: 'The host has locked it' } as never);
            },
          },
        };
      },
    };
    const leakyRun = await runSuite(leaky);
    expect(leakyRun.failed).toContain(MEETING_JOIN_CASES.noText);
  });

  it('phone adapter passes the suite', async () => {
    const phone = SUBJECTS.find((subject) => subject.id === 'channel.phone-twilio') as MeetingJoinSubjectFile;
    expect(phone.abilities).toEqual({ can_wait: true, labels_speakers: false, reports_participants: false });
    expect(WAY_ABILITIES.dial_in.names).toBe(phone.abilities.labels_speakers);
    expect(phone.outcomes).toEqual(['joined', 'locked', 'unreachable', 'bad_target', 'provider_error']);
    const { names, failed } = await runSuite(phone);
    expect(failed).toEqual([]);
    expect(names).toContain(MEETING_JOIN_CASES.wait);
    expect(names).not.toContain(MEETING_JOIN_CASES.speakers);
    expect(names).not.toContain(MEETING_JOIN_CASES.participants);
  });

  it('browser joiner passes the suite', async () => {
    const browser = SUBJECTS.find((subject) => subject.id === 'channel.meet-browser') as MeetingJoinSubjectFile;
    expect(browser.abilities).toEqual({ can_wait: true, labels_speakers: true, reports_participants: true });
    expect(WAY_ABILITIES.browser.names).toBe(browser.abilities.labels_speakers);
    const { names, failed } = await runSuite(browser);
    expect(failed).toEqual([]);
    expect(names).toEqual(expect.arrayContaining(Object.values(MEETING_JOIN_CASES)));
  });

  it('hosted joiner passes the suite', async () => {
    const hosted = SUBJECTS.find((subject) => subject.id === 'channel.meet-hosted') as MeetingJoinSubjectFile;
    expect(hosted.abilities).toEqual({ can_wait: true, labels_speakers: true, reports_participants: true });
    expect(WAY_ABILITIES.hosted.names).toBe(hosted.abilities.labels_speakers);
    const { names, failed } = await runSuite(hosted);
    expect(failed).toEqual([]);
    expect(names).toEqual(expect.arrayContaining(Object.values(MEETING_JOIN_CASES)));
  });

  it('abort and leave are safe to repeat', async () => {
    for (const subject of SUBJECTS) {
      const { failed } = await runSuite(subject);
      expect(failed, subject.id).not.toContain(MEETING_JOIN_CASES.abort);
    }
    // The same rule, on the scripted joiner directly: an abort settles a join in the lobby.
    const joiner = scriptedJoiner();
    joiner.script({ state: 'hold' });
    const abort = new AbortController();
    const joining = joiner.join({
      meetingId: 'meeting-abort-0001',
      target: { platform: 'zoom', displayName: 'Example Desk (AI assistant)' },
      signal: abort.signal,
      onWaiting: () => {},
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    abort.abort();
    await expect(joining).resolves.toEqual({ state: 'refused', reason: 'not_admitted' });
    await joiner.leave('meeting-abort-0001', 'not_admitted');
    await expect(joiner.leave('meeting-abort-0001', 'not_admitted')).resolves.toBeUndefined();
    expect(joiner.effectiveLeaves).toBe(1);
  });
});
