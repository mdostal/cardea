import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { collectModuleReferences, listSourceFiles, parseFile } from '../../../../test/support/source-scan.js';
import { settingsDocument } from '../../src/settings/schema.js';
import { mentionsRecordingField } from '../support/recording-fields.js';
import { OS_USER, settingsHome, snapshot } from './helpers.js';

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));

type Recording = { audio_default: boolean | null; per_call_override: boolean; announce: boolean };

/** Every recording change needs a person at the prompt (B5.27); this one says yes. */
const PERSON = { confirm: async () => true };

const recording = async (h: Awaited<ReturnType<typeof settingsHome>>, name = 'studio') =>
  ((await h.stored(name)).document as { recording: Recording }).recording;

describe('R0.15 settings: the recording block (B5.22)', () => {
  it('recording block has no silent audio default and validation', async () => {
    const h = await settingsHome();
    await h.add('everything', 'full');
    await h.add('team', 'internal-call-centre');
    // Whatever the type: audio is not chosen (null, not false), the other two are true.
    for (const name of ['studio', 'everything', 'team']) {
      expect(await recording(h, name), name).toEqual({ audio_default: null, per_call_override: true, announce: true });
    }
    const shown = await h.run(['settings', 'show', 'studio']);
    expect(shown.out).toMatch(/^recording\.audio_default\s+not chosen$/m);
    expect(shown.out).toMatch(/^recording\.per_call_override\s+true$/m);
    expect(shown.out).toMatch(/^recording\.announce\s+true$/m);

    // An unknown key or a wrong type is rejected naming the key, and nothing changes, even when a person confirms.
    const before = await snapshot(h);
    const set = (key: string, value: string) => h.run(['settings', 'set', 'studio', key, value], PERSON);
    expect((await set('recording.video_default', 'true')).err).toMatch(
      /^error: recording\.video_default is not a setting that can be set/,
    );
    expect((await set('recording.audio_default', 'sometimes')).err).toBe(
      'error: recording.audio_default must be true, false or unset (not chosen)\n',
    );
    // Only audio_default takes "not chosen"; the other two take a boolean and nothing else.
    expect((await set('recording.per_call_override', 'unset')).err).toBe(
      'error: recording.per_call_override must be true or false\n',
    );
    expect((await set('recording.announce', '1')).err).toBe('error: recording.announce must be true or false\n');
    expect(await snapshot(h)).toEqual(before);

    // The same rules in the document schema, for a document that reaches it another way.
    const { document } = await h.stored('studio');
    const withRecording = (block: unknown) => settingsDocument.safeParse({ ...(document as object), recording: block });
    const valid = { audio_default: null, per_call_override: true, announce: true };
    expect(withRecording(valid).success).toBe(true);
    expect(withRecording({ ...valid, audio_default: false }).success).toBe(true);
    const messages = (block: unknown) => withRecording(block).error?.issues.map((issue) => issue.message) ?? [];
    expect(messages({ ...valid, audio_default: 'yes' })).toEqual([
      'recording.audio_default must be true, false or not chosen',
    ]);
    expect(messages({ ...valid, per_call_override: null })).toEqual([
      'recording.per_call_override must be true or false',
    ]);
    expect(messages({ ...valid, announce: 'no' })).toEqual(['recording.announce must be true or false']);
    expect(withRecording({ ...valid, video_default: true }).error?.issues[0]).toMatchObject({
      code: 'unrecognized_keys',
      keys: ['video_default'],
    });
    expect(withRecording({ per_call_override: true, announce: true }).success).toBe(false);

    // An explicit choice is recorded, and can be taken back to "not chosen".
    expect((await set('recording.audio_default', 'false')).code).toBe(0);
    expect((await recording(h)).audio_default).toBe(false);
    expect((await h.run(['settings', 'show', 'studio'])).out).toMatch(/^recording\.audio_default\s+false$/m);
    expect((await set('recording.audio_default', 'unset')).code).toBe(0);
    expect((await recording(h)).audio_default).toBeNull();
  });

  it('announce stays true when audio is on', async () => {
    const h = await settingsHome();
    const set = (key: string, value: string) => h.run(['settings', 'set', 'studio', key, value], PERSON);
    const rule =
      'error: the settings are not valid: recording.announce cannot be false while recording.audio_default is true: ' +
      'callers are told when audio is recorded\n';

    // Audio on first: announce cannot then be turned off.
    expect((await set('recording.audio_default', 'true')).code).toBe(0);
    let before = await snapshot(h);
    const refused = await set('recording.announce', 'false');
    expect(refused.code).toBe(1);
    expect(refused.err).toBe(rule);
    expect(await snapshot(h)).toEqual(before);

    // Announce off first (audio off): audio cannot then be turned on.
    expect((await set('recording.audio_default', 'false')).code).toBe(0);
    expect((await set('recording.announce', 'false')).code).toBe(0);
    before = await snapshot(h);
    expect((await set('recording.audio_default', 'true')).err).toBe(rule);
    expect(await snapshot(h)).toEqual(before);
    expect(await recording(h)).toEqual({ audio_default: false, per_call_override: true, announce: false });
  });

  it('recording is audited', async () => {
    const h = await settingsHome();
    const set = (key: string, value: string) => h.run(['settings', 'set', 'studio', key, value], PERSON);
    await set('recording.audio_default', 'true');
    await set('recording.per_call_override', 'false');
    await set('recording.audio_default', 'unset');
    await set('recording.announce', 'false');

    // Like any settings change: one row each, with the key, from and to, and confirmed by a person (B5.27).
    const row = (setting_key: string, from_value: string, to_value: string) => ({
      kind: 'settings_changed',
      actor: 'operator',
      setting_key,
      from_value,
      to_value,
      surface: 'cli',
      os_user: OS_USER,
      confirmed_via: 'prompt',
      seeded: null,
    });
    expect((await h.audit('studio')).filter((entry) => entry.seeded === null)).toEqual([
      row('recording.audio_default', 'not_chosen', 'true'),
      row('recording.per_call_override', 'true', 'false'),
      row('recording.audio_default', 'true', 'not_chosen'),
      row('recording.announce', 'true', 'false'),
    ]);
  });

  // s1-recording-minimum: the block now takes effect, through exactly one reader outside
  // src/settings, `recording/reader.ts`. (This test was "nothing reads the recording block yet".)
  it('one module outside settings reads the recording block', () => {
    const settingsDir = resolve(appSrc, 'settings');
    const inSettings = (path: string) => path === settingsDir || path.startsWith(`${settingsDir}${sep}`);
    const outside = listSourceFiles(appSrc).filter((file) => !inSettings(file));
    expect(outside.length).toBeGreaterThan(50);

    // Grep: no module outside src/settings names a field of the block or reaches into it, except
    // the one reader and setup's writers below.
    // The wizard asks the recording question (D26, B6.19): its step names the fields as answer keys
    // and turns its own answers into the choice to store, the plan notes the answer keys and setup
    // maps a flag to the answer and hands it to the seed. A setup interview's card does the same (S16-10).
    // They write the block; none reads it.
    const WRITERS = [
      join('intake', 'apply.ts'),
      // Says, in an approval, whether the answers ask for call audio to be recorded.
      join('operations', 'ops', 'receptionist.ts'),
      join('operations', 'ops', 'setup.ts'),
      join('wizard', 'plan.ts'),
      join('wizard', 'steps', 'recording.ts'),
    ];
    const READER = join('recording', 'reader.ts');
    const mentions = outside
      .filter(mentionsRecordingField)
      .map((file) => relative(appSrc, file))
      .filter((file) => !WRITERS.includes(file));
    expect(mentions).toEqual([READER]);
    // The pattern does find the block where it lives.
    expect(listSourceFiles(settingsDir).some(mentionsRecordingField)).toBe(true);

    // Imports: the settings modules are reached from the composition root (to build the operation
    // services for the CLI and the running service), the create path (to seed a new receptionist) and
    // setup and a setup interview's cards, which read the type presets; setup also hands its choices to the seed and reads the adapters of the
    // receptionist it made; the retention sweep reads its periods; settings.set imports only the protected keys. The one reader is the recording reader.
    // The connected text channels (channels plan 4.2) read the `channels` and `text` blocks, never `recording`,
    // and the join policy, the joiner list and who is expected in a meeting (meetings plan 4.7) read the `meetings` block only;
    // so do the phone wiring, for dialling into a meeting, the hosted bot's wiring, and the start hook, which asks
    // whether a receptionist needs the public address for that bot or for other agents. Booking reads the
    // `booking` block, and so does a meeting chat import (its time zone) beside `meetings.keep_days`. The check of the agent
    // channel reads the `channels` block. The start warning about a missing Chrome reads the `meetings` block.
    // The improvement loop (PANT-3316) reads and writes the `improve` and `persona` keys through its service in
    // core/call-improve.ts and its operations; operations/types.ts imports only the type of its history store.
    // The install's Flayr account (PANT-3381) reads the install-wide `flayr.base_url` setting.
    const importers = outside
      .filter((file) =>
        collectModuleReferences(parseFile(file)).some(
          (ref) => ref.specifier.startsWith('.') && inSettings(resolve(dirname(file), ref.specifier)),
        ),
      )
      .map((file) => relative(appSrc, file))
      .sort();
    expect(importers).toEqual([
      // The daily brief (PANT-3340) reads a receptionist's `channels` list only, to check its destination.
      join('brief', 'daily.ts'),
      join('character', 'flayr-account.ts'),
      join('cli', 'services.ts'),
      // The approvals store reads the install-wide `approvals.wait_minutes` setting, for how long a request waits (PANT-3542).
      join('control', 'approvals', 'store.ts'),
      // Reads the booking calendar of each receptionist for the calendar page (PANT-3608).
      join('control', 'ui', 'booking-route.ts'),
      // Reads each receptionist's chosen calendar and booking adapters, to tell which use the install's Google client
      // (PANT-3661); taking Google off goes through services.dropGoogle, handed in by core/main.ts.
      join('control', 'ui', 'google-route.ts'),
      // Reads a receptionist's chosen adapters, channels and joiners, to tell which adapter takes a key typed in the
      // browser (PANT-3412); the keys themselves are written by settings/adapter-keys.ts, handed in by core/main.ts.
      join('control', 'ui', 'person-route.ts'),
      // Reads the chosen phone company, voice and number of a receptionist for the Phone line page (PANT-3453).
      join('control', 'ui', 'phone-route.ts'),
      join('core', 'account-memory.ts'),
      join('core', 'adapters.ts'),
      join('core', 'agent-peers.ts'),
      // Booking reads the `booking` block (event type, time zone, meet_link, create_mode; PANT-2718).
      join('core', 'booking.ts'),
      // Booking research reads only notices.include_brief (PANT-3324).
      join('core', 'briefs.ts'),
      // Reads `adapters.contacts_sink` and `contacts_sink.auto_send`, to offer a finished call's person (PANT-2881).
      join('core', 'call-contacts.ts'),
      join('core', 'call-improve.ts'),
      join('core', 'call-judge.ts'),
      // The one-pager ask reads `house_rules.ask_one_pager` and `one_pager_auto_send` (PANT-3530).
      join('core', 'call-one-pager.ts'),
      join('core', 'caller-cards.ts'),
      // How many calls the phone account holds, where a Plivo line may call meetings (PANT-4256): reads `meetings` only.
      join('core', 'calls-at-once.ts'),
      join('core', 'channels-services.ts'),
      join('core', 'connected-channels.ts'),
      join('core', 'connected-side.ts'),
      // Reads the `adapters` block only, to open the chosen contact check (PANT-4920).
      join('core', 'contact-check.ts'),
      // Reads the `adapters` block only, to tell a chosen contact book from none.
      join('core', 'contacts-sink.ts'),
      join('core', 'data-handling.ts'),
      join('core', 'doctor.ts'),
      // Inbound triage reads the `context_asks` lines for the context-first ask (PANT-2946).
      // Human Review before sending (PANT-3807) reads the `human_review` switches and the `send_approvals` adapter.
      join('core', 'human-review.ts'),
      join('core', 'inbound-triage.ts'),
      join('core', 'init.ts'),
      // The install storage choice (PANT-2887): `storage_adapter` and the restic repository, install settings only.
      join('core', 'install-storage.ts'),
      join('core', 'main.ts'),
      // Extraction reads only the channel number to interpret national phone numbers.
      join('core', 'meeting-contacts.ts'),
      // The meeting preflight reads the joiner settings and event filter.
      join('core', 'meeting-doctor.ts'),
      // A meeting's people wait in the outbox only when a contact book is chosen (adapters.contacts_sink).
      join('core', 'meeting-outbox.ts'),
      // Whether a receptionist is ready for a meeting (PANT-3284): these two read everything but `recording`.
      join('core', 'meeting-readiness.ts'),
      // The adapters that fetch a meeting service's own transcript (PANT-4312) are entries of `meetings.joiners`.
      join('core', 'meeting-transcripts.ts'),
      join('core', 'meetings-access.ts'),
      join('core', 'meetings-capture.ts'),
      join('core', 'meetings-chat.ts'),
      // Whether recording on this computer is in the order of a meeting's service (PANT-4311).
      join('core', 'meetings-fallback.ts'),
      join('core', 'meetings-live.ts'),
      join('core', 'meetings-watch.ts'),
      join('core', 'meetings.ts'),
      // Reads the time zone of the `booking` block, for the hours agents may ask for a call to the operator (PANT-3665).
      join('core', 'operator-call.ts'),
      join('core', 'outreach.ts'),
      // Reads `callers.shared_memory` only, to resolve a contact's links across receptionists (PANT-2796).
      join('core', 'pairing-side.ts'),
      join('core', 'receptionist-runtime.ts'),
      // Shows what callers hear first on a recorded call, with the stored greeting and wording (PANT-4294).
      join('core', 'recording-words.ts'),
      // Reads only the default of the install setting `meeting_seat_mb` (PANT-2888).
      join('core', 'seat-memory.ts'),
      join('core', 'start-warnings.ts'),
      // Connecting off-site backups writes the install storage settings (PANT-2887).
      join('core', 'storage-services.ts'),
      // A try-it conversation reads how it sounds now: `persona.fillers` and `chattiness` (PANT-3007).
      join('core', 'stored-try.ts'),
      // Reads the `brain` block, to show which models a receptionist thinks with (PANT-3537).
      join('core', 'thinking.ts'),
      // Reads which of the operator's own calendars are shown, and the joining rules (PANT-3758).
      join('core', 'your-calendars.ts'),
      join('intake', 'apply.ts'),
      join('lifecycle', 'backup-restore.ts'),
      // Moving a whole install (PANT-2886): which copy answers, install settings only.
      join('lifecycle', 'install-pack.ts'),
      join('lifecycle', 'remove.ts'),
      // Private notes (s18-private-notes) take the type of `meetings.companion.private_note`.
      join('meetings', 'companion', 'delivery.ts'),
      // The inside step (s18-notice) takes its limits' ranges and a role's `meetings.companion` limits.
      // The internal role's own limits for private notes, `meetings.companion.role_*` (PANT-3493).
      join('meetings', 'companion', 'notice-sources.ts'),
      join('meetings', 'companion', 'notice.ts'),
      // The internal assistant sitting in (s18) reads the receptionist's `meetings.companion.sit_in` default.
      join('meetings', 'companion', 'store.ts'),
      // Cover for me (s19) reads the role's `meetings.cover` values beside a meeting's own.
      join('meetings', 'cover', 'settings.ts'),
      join('meetings', 'cover', 'store.ts'),
      join('meetings', 'hosted.ts'),
      join('meetings', 'joiners.ts'),
      // Where the operator is there themselves (PANT-4525): the `meetings` block, for who they are and what then holds.
      join('meetings', 'operator-there.ts'),
      join('meetings', 'people.ts'),
      join('meetings', 'policy.ts'),
      join('meetings', 'readiness.ts'),
      // One meeting's research override (PANT-3342) is checked against the `research` block's values.
      join('meetings', 'research.ts'),
      join('meetings', 'rules.ts'),
      join('meetings', 'stance-choice.ts'),
      // Which transcript adapter serves a meeting (PANT-4312).
      join('meetings', 'transcripts', 'plan.ts'),
      // What the operator reads of the ways into each service's meetings (PANT-4311).
      join('meetings', 'way-in.ts'),
      join('meetings', 'ways-list.ts'),
      // A dispatch reads the stored connections and how long a held reply waits (PANT-2939), handed to the engine.
      join('operations', 'dispatch-settings.ts'),
      // `cardea setup model` stores the install's own model (PANT-3397); it reads no receptionist's settings.
      join('operations', 'interactive', 'setup-model.ts'),
      join('operations', 'ops', 'calls-improve.ts'),
      // The names of the meeting services, for a line that one of them wrote down (PANT-4312).
      join('operations', 'ops', 'calls.ts'),
      // The Inbox list reads the `channels` block and the response switches: where approving a draft sends it (PANT-2940).
      join('operations', 'ops', 'inbound.ts'),
      // Reads only the length caps of a persona, for the playbook an interview writes (PANT-3461).
      join('operations', 'ops', 'intake.ts'),
      // Who may use shared facts (PANT-3520): the type, the knowledge levels and the playbook.
      join('operations', 'ops', 'knowledge-answering.ts'),
      join('operations', 'ops', 'meetings-cover.ts'),
      // Reads the install's `project.logo_url` for the side panel's manifest.
      join('operations', 'ops', 'meetings-panel.ts'),
      // Sets one meeting's research override; raising it is protected (PANT-3342, D41).
      join('operations', 'ops', 'meetings-research.ts'),
      // The form of a calendar id, for the choice made for a calendar (PANT-4301).
      join('operations', 'ops', 'meetings-stance.ts'),
      // The form of a calendar id and the most that may be chosen (PANT-3758).
      join('operations', 'ops', 'meetings-yours.ts'),
      // The names of the meeting services and of the ways into their meetings (PANT-4311).
      join('operations', 'ops', 'meetings.ts'),
      // The phone agent page (PANT-3646) reads the chosen phone agent's settings and voice runtime, and keeps the voice
      // and number chosen there.
      join('operations', 'ops', 'phone-agent.ts'),
      // Scenario validation uses the meeting fields only, before queuing the batch.
      join('operations', 'ops', 'scenario.ts'),
      // The call screen's lookup (s24-research) reads `screen.spend_cents` only, for the call's spend.
      join('operations', 'ops', 'screen.ts'),
      join('operations', 'ops', 'settings.ts'),
      // Previews the proposed seed before creation. No stored recording policy is read.
      join('operations', 'ops', 'setup-apply.ts'),
      join('operations', 'types.ts'),
      // The date check (PANT-4343) reads the time zone and the free-day rules (PANT-4344) read `booking`, never `recording`.
      join('outgoing', 'date-check.ts'),
      join('outgoing', 'free-day.ts'),
      // The check before sending reads which mailboxes are connected.
      join('outgoing', 'mailboxes.ts'),
      // A phone agent's instructions (PANT-3630) are written from the screening settings; it never reads `recording`.
      join('phone-agent', 'services.ts'),
      // Who holds and who answers each phone number (PANT-3521); it reads `adapters` and never `recording`.
      join('phone', 'lines.ts'),
      join('phone', 'meeting-dial.ts'),
      join('phone', 'setup.ts'),
      join('phone', 'start-hook.ts'),
      join('phone', 'stored.ts'),
      // The push service reads the `push` switches only, to skip a kind that is off (s12-push).
      // Pushes wait for the daily list or a score by `house_rules.delivery` (PANT-3530).
      join('push', 'delivery.ts'),
      join('push', 'service.ts'),
      READER,
      // Whether a held reply needs Human Review reads the `human_review` switches only (PANT-3807).
      join('replies', 'review.ts'),
      // Learn from my calls takes the caller-list form and the urgent-sign cap, to check a suggestion (PANT-3530).
      join('rules-learn', 'suggest.ts'),
      // The call screen's spend reads only the limits of `screen.spend_cents` (s24-points, PANT-3510).
      join('screen', 'spend.ts'),
      // Improve for others reads the `improve` keys and the loop's versions only, to find candidates (PANT-3497).
      join('share', 'candidate-source.ts'),
      // And its budget and the screening questions, to restate them as lessons (PANT-3498).
      join('share', 'prepare.ts'),
      // Stores the `update.*` install settings: mode, window, source, failed (PANT-3318).
      join('update', 'services.ts'),
      // Which copy of an install answers, and the names of keys to paste again (PANT-2886).
      join('where', 'whole-install.ts'),
      join('wizard', 'apply.ts'),
      join('wizard', 'calendar-read.ts'),
      join('wizard', 'setup.ts'),
      join('wizard', 'steps', 'calendar.ts'),
      // The wizard step that writes the `context_asks` lines (PANT-2946, D16).
      join('wizard', 'steps', 'context-asks.ts'),
      join('wizard', 'steps', 'core.ts'),
      join('wizard', 'steps', 'screening.ts'),
      // How it sounds reads the persona caps and the offer format (PANT-3007).
      join('wizard', 'steps', 'sound.ts'),
      join('wizard', 'steps', 'storage.ts'),
    ]);
    const opImports = collectModuleReferences(parseFile(resolve(appSrc, 'operations', 'ops', 'settings.ts')))
      .map((ref) => ref.specifier)
      .filter((specifier) => specifier.includes('settings/'));
    expect(opImports).toEqual(['../../settings/protected.js']);
  });
});

function join(...parts: string[]): string {
  return parts.join(sep);
}
