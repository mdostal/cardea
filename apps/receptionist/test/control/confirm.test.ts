// B6b.7: operations outside the approval class that declare `confirm` require `confirm === describe(input)`
// over API and MCP; a missing or different value returns `confirm_required` (HTTP 409) naming the exact
// string and changes nothing; with the exact string it runs.
import { describe, expect, it } from 'vitest';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { extendInputWithConfirm } from '../../src/control/confirm.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import { createOperationRegistry } from '../../src/operations/registry.js';
import type { AnyOperation, OperationServices } from '../../src/operations/types.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { makeHome } from '../store/fixtures.js';

/** Every operation outside `approval_required` that declares `confirm` on API or MCP. */
const CONFIRM_OPS: readonly AnyOperation[] = operations.operations.filter(
  (op) => op.confirm !== undefined && op.class !== 'approval_required' && (op.surfaces.api || op.surfaces.mcp),
);

/** Sample inputs that trigger `op.confirm.required(input) === true` for each confirm-declaring op. */
const SAMPLE_INPUTS: Record<string, Record<string, unknown>> = {
  'assistants.set': { assistant: 'front', name: 'Ada' },
  'brief.daily.set': { to: 'channel', receptionist: 'studio', connection: 'channel.slack' },
  'meetings.notes_to.set': { to: 'channel', receptionist: 'studio', connection: 'channel.slack' },
  'assistants.remove': { assistant: 'front' },
  'roles.assign': { role: 'studio', audience: 'outside', default_assistant: 'front' },
  'numbers.assign': { number: '+14155550100', receptionist: 'studio' },
  'numbers.release': { number: '+14155550100' },
  'numbers.name_lookup': { number: '+14155550100', state: 'on' },
  'numbers.fallback': { number: '+14155550100', address: 'https://backup.example.test/answer' },
  'numbers.assistant': { slug: 'studio', assistant: 'front' },
  'meetings.assistant': { slug: 'studio', id: 'meeting-1', assistant: 'front' },
  'meetings.research': { slug: 'studio', id: 'meeting-1', in_calls: 'off' },
  'settings.set': { slug: 'studio', key: 'level', value: 'responding' },
  'update.mode': { mode: 'notify' },
  'update.window': { minutes: 90 },
  'update.send': { host: 'cardea-box' },
  'settings.rules.set': { slug: 'studio', block: 'answers', never_say_add: 'home address' },
  'intake.remove': { slug: 'studio', name: 'first-interview' },
  'calls.recording.stop': { slug: 'studio', session_id: 'call-1' },
  'calls.improve.accept': { slug: 'studio', proposal: 'p1' },
  'calls.improve.undo': { slug: 'studio', version: 'v1' },
  'calls.recording.start': { slug: 'studio', session_id: 'call-1' },
  'calls.live.take': { slug: 'studio', session_id: 'call-1' },
  'calls.live.forward': { slug: 'studio', session_id: 'call-1', target_id: 'operator' },
  'calls.live.end': { slug: 'studio', session_id: 'call-1' },
  'numbers.buy': { slug: 'studio', country: 'US', number: '+14155550100' },
  'numbers.bind': { slug: 'studio' },
  'ui.sessions.revoke': { id: 'ui_0123456789abcdef' },
  // Narrowing only: widening to guests needs a person's approval, never a typed confirmation.
  'channels.audience': { slug: 'studio', adapter: 'channel.test-chat', audience: 'operator_only' },
  'channels.disconnect': { slug: 'studio', adapter: 'channel.test-chat' },
  'a2a.peers.remove': { slug: 'studio', peer: 'peer_0123456789abcdef' },
  'contacts.identities.unlink': { slug: 'studio', account: 'ct_0123456789abcdef01234567' },
  'meetings.tool': { slug: 'studio', id: 'meeting-1', action: 'end_for_all' },
  'meetings.admit': { slug: 'studio', id: 'meeting-1', name: 'Example Guest' },
  'meetings.approve': { slug: 'studio', id: 'meeting-1' },
  'meetings.yours.send': { slug: 'studio', id: 'a'.repeat(32) },
  // Without `busy`: no longer counting a calendar as busy needs a person's approval.
  'meetings.yours.choose': { slug: 'studio', show: ['team@example.com'] },
  // Listening only goes straight through; anything that lets it speak more is confirmed.
  'meetings.stance': { slug: 'studio', id: 'meeting-1', stance: 'host' },
  // Turning it off: one more calendar needs a person's approval.
  'meetings.yours.notes': { slug: 'studio', calendars: [] },
  'meetings.capture.start': { slug: 'studio', id: 'meeting-1', notice: 'chat' },
  'meetings.companion.slack.clear': { slug: 'studio' },
  'meetings.companion': { slug: 'studio', id: 'meeting-1', companion: 'on' },
  'meetings.contacts.extract': { slug: 'studio', id: 'meeting-1' },
  'meetings.contacts.approve': { slug: 'studio', id: 'meeting-1', contact: 'draft-1' },
  'meetings.contacts.reject': { slug: 'studio', id: 'meeting-1', contact: 'draft-1' },
  'meetings.contacts.edit': { slug: 'studio', id: 'meeting-1', contact: 'draft-1', field: 'role', value: 'Designer' },
  'meetings.followup.build': { slug: 'studio', id: 'meeting-1' },
  'quarantine.add': { slug: 'studio', thread: 'thread1' },
  'dispatch.cancel': { slug: 'studio', id: 'dsp_0123456789abcdef' },
  'dispatch.one_pager': { slug: 'studio', to: 'quinn@northbridge-partners.example' },
  'dispatch.webhook.clear': { slug: 'studio' },
  'meetings.decline': { slug: 'studio', id: 'meeting-1' },
  'meetings.join': { slug: 'studio', way_in: 'https://example.zoom.us/j/00000000000' },
  'meetings.mode': { slug: 'studio', id: 'meeting-1', mode: 'networking' },
  'meetings.joiners.remove': { slug: 'studio', adapter: 'channel.test-meet' },
  'meetings.chat.import': {
    slug: 'studio',
    chat: { name: 'chat.txt', text: 'Ada Example\n10:00 AM\nHello' },
    meeting: 'meeting-1',
  },
  'knowledge.add': { slug: 'studio', kind: 'faq', title: 'Opening hours', body: 'Weekdays.', public: true },
  'knowledge.update': { slug: 'studio', id: 'opening-hours', private: true },
  'knowledge.remove': { slug: 'studio', id: 'opening-hours' },
  'room_sound.remove': { name: 'my-room' },
  'knowledge.publish': {
    review: { targets: ['studio'], facts: [{ topic: 'hours', title: 'Hours', text: 'Weekdays.' }], answering: false },
  },
  'knowledge.facts.share': { slug: 'studio', list: '0123456789abcdef', others: [], answering: true },
  'knowledge.approve': { slug: 'studio', draft: '0123456789abcdef', except: [], answering: false },
  'knowledge.import': { slug: 'studio', file: { name: 'faq.yaml', text: 'version: 1\nentries: []\n' }, prune: true },
  'contacts.import': { slug: 'studio', file: { name: 'people.csv', text: 'Name,Email\n' } },
  'memory.account.set': { slug: 'studio', phone: '+13035550101', key: 'plan', value: 'Pro' },
  'memory.account.import': {
    slug: 'studio',
    file: { name: 'accounts.csv', text: 'phone,key,value\n+13035550101,plan,Pro\n' },
    dry_run: false,
  },
  'memory.cards.build': { slug: 'studio', dry_run: false },
  'memory.move': { slug: 'studio', to: 'memory.mnemosyne' },
  'where.service.remove': {},
  // Into the library only: confirmed (s20-flayr-pick-import); onto a receptionist or from a folder it asks.
  'character.import': { flayr: 'two' },
  'value.suggestion.confirm': { slug: 'frontdesk', id: 'vs_0123456789abcdef01234567' },
  'value.suggestion.change': { slug: 'frontdesk', id: 'vs_0123456789abcdef01234567', outcome: 'operator' },
  'value.suggestion.drop': { slug: 'frontdesk', id: 'vs_0123456789abcdef01234567' },
  'value.autonomy.set': { slug: 'frontdesk', kind: 'buy', level: 'assign_and_tell' },
  // Switching off deletes the shares not approved; switching on is approved elsewhere.
  'share.set': { on: false },
  'share.drop': { id: '0123456789abcdef' },
  // Setting the address is confirmed (and approved elsewhere); clearing it takes effect at once.
  'share.repository': { repository: 'example-org/lessons' },
};

const KNOWLEDGE_ENTRY = {
  id: 'opening-hours',
  kind: 'faq',
  title: 'Opening hours',
  body: 'Weekdays.',
  tags: [],
  public: false,
  level: 'private',
  provenance: 'operator',
  import_file: null,
  updated_at: '2026-01-01T00:00:00.000Z',
};

function makeRecordingRegistry(op: AnyOperation) {
  let runs = 0;
  const wrapped: AnyOperation = {
    ...op,
    // Remove approvalRequiredWhen for the confirm-only test of low-risk writes when needed.
    approvalRequiredWhen: undefined,
    handler: async (_ctx, _input) => {
      runs += 1;
      if (op.name === 'settings.set') {
        return {
          receptionist: 'studio',
          setting: 'level',
          changed: true,
          revision: 2,
          next: 'cardea settings show studio',
        };
      }
      if (op.name === 'settings.rules.set') {
        return {
          receptionist: 'studio',
          setting: 'response_rules.answers',
          changed: true,
          revision: 2,
          next: 'cardea settings rules show studio',
        };
      }
      if (op.name === 'calls.recording.stop') {
        return { session_id: 'call-1', recording: 'stopped', changed: true };
      }
      if (op.name === 'calls.recording.start') return { session_id: 'call-1', recording: 'recording' };
      if (op.name === 'calls.live.take') return { session_id: 'call-1', mode: 'operator' };
      if (op.name === 'calls.live.forward') return { session_id: 'call-1', target_id: 'operator', simulated: false };
      if (op.name === 'calls.live.end') return { session_id: 'call-1', ended: true, changed: true };
      if (op.name === 'numbers.buy') {
        return { receptionist: 'studio', number: '+13035550101', how: 'bought', next: 'cardea numbers bind studio' };
      }
      if (op.name === 'numbers.bind') {
        return { receptionist: 'studio', number: '+14155550100', bound: 'now', next: 'cardea start' };
      }
      if (op.name === 'ui.sessions.revoke') {
        return { revoked: true, id: 'ui_0123456789abcdef' };
      }
      if (op.name === 'channels.audience' || op.name === 'channels.disconnect') {
        return {
          receptionist: 'studio',
          adapter: 'channel.test-chat',
          changed: true,
          revision: 2,
          lines: [],
          next: 'cardea channels list studio',
        };
      }
      if (op.name === 'a2a.peers.remove') {
        return {
          receptionist: 'studio',
          peer: {
            id: 'peer_0123456789abcdef',
            state: 'removed',
            created_at: '2026-01-01T00:00:00.000Z',
            rotated_at: null,
            removed_at: '2026-01-01T00:00:00.000Z',
          },
          lines: [],
          next: 'cardea a2a peers list studio',
        };
      }
      if (op.name === 'contacts.identities.unlink') {
        return {
          receptionist: 'studio',
          changed: true,
          link: {
            account: 'ct_0123456789abcdef01234567',
            contact: 'ct_89abcdef0123456789abcdef',
            kind: 'scripted',
            linked_by: 'operator',
            linked_at: '2026-01-01T00:00:00.000Z',
          },
          lines: [],
          next: 'cardea contacts identities list studio',
        };
      }
      if (op.name === 'contacts.import') {
        return {
          file: 'people.csv',
          format: 'csv',
          dry_run: false,
          added: { count: 0, rows: [] },
          updated: { count: 0, rows: [] },
          skipped: { count: 0, rows: [], reasons: {} },
          conflicts: { count: 0, rows: [] },
          dropped_values: { count: 0, rows: [] },
        };
      }
      if (op.name === 'meetings.joiners.remove') {
        return {
          receptionist: 'studio',
          adapter: 'channel.test-meet',
          changed: true,
          revision: 2,
          next: 'cardea settings show studio',
        };
      }
      if (op.name === 'assistants.set') return { slug: 'front', status: 'stored' };
      if (op.name === 'assistants.remove') return { slug: 'front', status: 'removed' };
      if (op.name === 'numbers.assign')
        return { number: '+14155550100', receptionist: 'studio', assistant: 'studio', allowed: ['studio'] };
      if (op.name === 'numbers.release') return { number: '+14155550100', note: 'ok' };
      if (op.name === 'numbers.name_lookup') return { number: '+14155550100', name_lookup: true, note: 'ok' };
      if (op.name === 'numbers.fallback')
        return { number: '+14155550100', fallback: 'https://backup.example.test/answer', note: 'ok' };
      if (op.name === 'numbers.assistant') return { receptionist: 'studio', assistant: 'front' };
      if (op.name === 'meetings.assistant') return { receptionist: 'studio', id: 'meeting-1', assistant: 'front' };
      if (op.name === 'meetings.research')
        return { receptionist: 'studio', id: 'meeting-1', research: { in_calls: 'off' } };
      if (op.name === 'roles.assign') {
        return {
          status: 'stored',
          role: {
            role: 'studio',
            audience: 'outside',
            default_assistant: 'front',
            allowed: [],
            derived: false,
            pick: 'one',
            mix: null,
          },
          warning: null,
        };
      }
      if (op.name === 'meetings.chat.import') {
        return {
          meeting: 'meeting-1',
          created: false,
          dry_run: false,
          layout: 'panel_copy',
          platform: 'zoom',
          time_zone: 'UTC',
          found: 1,
          added: 1,
          duplicates: 0,
          system_lines: 0,
          unread_lines: 0,
          shortened: 0,
          authors: 1,
          first_at: '2026-12-14T10:00:00.000Z',
          last_at: '2026-12-14T10:00:00.000Z',
          kept_until: '2027-01-13T10:30:00.000Z',
          preview: [],
        };
      }
      if (op.name === 'meetings.contacts.extract') return { added: 1, incomplete: false };
      if (op.name === 'meetings.followup.build') return { people: 1, fits: 0, incomplete: false };
      if (op.name.startsWith('meetings.contacts.')) return { id: 'draft-1', state: 'draft' };
      if (op.name === 'meetings.capture.start') {
        return {
          id: 'meeting-1',
          capture: 'capture-1',
          tracks: 'room_and_mic',
          source: 'pipewire',
          notice: 'chat',
          notice_at: '2026-01-01T00:00:00.000Z',
          transcribing: true,
          audio_kept: false,
        };
      }
      if (op.name === 'meetings.stance') {
        const meeting = {
          stance: 'host',
          stance_from: 'meeting',
          answer_to_name: true,
          answer_to_name_from: 'receptionist',
        };
        return { meeting, changed: true };
      }
      if (op.name === 'meetings.yours.notes') return { receptionist: 'studio', changed: true, calendars: 0 };
      if (op.name === 'meetings.yours.choose') return { receptionist: 'studio', changed: true, shown: 1 };
      if (op.name === 'meetings.tool') return { result: 'ended' };
      if (op.name === 'value.autonomy.set')
        return {
          kind: 'buy',
          from: 'assistant_calls',
          to: 'assign_and_tell',
          changed: true,
          next: 'cardea value autonomy frontdesk',
        };
      if (op.name === 'share.set') return { on: false, changed: true, deleted: 0, next: 'cardea share list' };
      if (op.name === 'share.drop') return { id: '0123456789abcdef', state: 'dropped', next: 'cardea share list' };
      if (op.name === 'share.repository')
        return { repository: 'example-org/lessons', changed: true, next: 'cardea share export <id>' };
      if (op.name === 'meetings.mode') return { id: 'meeting-1', mode: 'networking', changed: true };
      if (op.name.startsWith('value.suggestion.'))
        return {
          suggestion: {
            id: 'vs_0123456789abcdef01234567',
            item: 'booking',
            connection: '',
            item_id: 'booking-1',
            kind: 'other',
            score: 75,
            rating_version: 1,
            policy_revision: 0,
            proposed: 'operator',
            proposed_to: null,
            waits: true,
            told: false,
            state: 'confirmed',
            assigned: 'operator',
            assigned_to: null,
            rating: null,
            created_at: '2026-12-25T10:00:00.000Z',
            answered_at: '2026-12-25T10:01:00.000Z',
          },
          in_force: null,
          meetings: [],
        };
      if (op.name === 'meetings.companion.slack.clear') return { cleared: true };
      if (op.name === 'meetings.companion')
        return { id: 'meeting-1', companion: 'on', source: 'meeting', room: 'voice', changed: true };
      if (op.name === 'meetings.notes_to.set') {
        return {
          on: true,
          destination: { kind: 'channel', receptionist: 'studio', connection: 'channel.slack' },
        };
      }
      if (op.name.startsWith('meetings.')) return { id: 'meeting-1', state: 'scheduled', changed: true };
      if (op.name === 'knowledge.add' || op.name === 'knowledge.update') return { entry: KNOWLEDGE_ENTRY };
      if (op.name === 'intake.remove') return { name: 'first-interview', removed: true };
      if (op.name === 'character.import') {
        return {
          receptionist: null,
          id: 'chr_0123456789abcdef',
          name: 'Two',
          adapter: 'character.flayr',
          source: 'two',
          credit: null,
          fallbacks: [],
          next: 'cardea character list',
        };
      }
      if (op.name === 'calls.improve.accept') {
        return { receptionist: 'studio', proposal: 'p1', version: 'v1', next: 'cardea calls improve-undo v1' };
      }
      if (op.name === 'calls.improve.undo')
        return { receptionist: 'studio', version: 'v1', next: 'cardea calls improve-list' };
      if (op.name === 'knowledge.remove') return { id: 'opening-hours', removed: true };
      if (op.name === 'room_sound.remove') return { kind: 'own', name: 'my-room.wav', removed: true, left: 0 };
      if (op.name === 'knowledge.publish') return { added: 1 };
      if (op.name === 'knowledge.facts.share') {
        return {
          receptionist: 'studio',
          shared: 1,
          rules: 0,
          receptionists: [],
          next: 'cardea knowledge public studio',
        };
      }
      if (op.name === 'knowledge.approve') {
        return {
          receptionist: 'studio',
          published: ['opening-hours'],
          unchanged: [],
          answering: false,
          next: 'cardea settings rules show studio',
        };
      }
      if (op.name === 'knowledge.import') {
        return {
          file: 'faq.yaml',
          dry_run: false,
          added: [],
          updated: [],
          unchanged: [],
          removed: [],
          made_public: [],
        };
      }
      if (op.name === 'memory.account.set') {
        return { receptionist: 'studio', contact_id: 'ct_000000000000000000000000', key: 'plan' };
      }
      if (op.name === 'memory.account.import') {
        return {
          file: 'accounts.csv',
          dry_run: false,
          written: { count: 1, rows: [1] },
          skipped: { count: 0, rows: [], reasons: {} },
        };
      }
      if (op.name === 'memory.cards.build') {
        return { receptionist: 'studio', dry_run: false, model_calls: 2, updated: 2, failed: 0 };
      }
      if (op.name === 'memory.move') {
        return {
          receptionist: 'studio',
          to: 'memory.mnemosyne',
          cards_found: 1,
          cards_copied: 1,
          conversations_found: 1,
          conversations_copied: 1,
          counts_match: true,
        };
      }
      if (op.name === 'dispatch.cancel') return { id: 'dsp_0123456789abcdef', cancelled: 1, dropped_drafts: 0 };
      if (op.name === 'dispatch.webhook.clear') return { cleared: true };
      if (op.name === 'dispatch.one_pager')
        return {
          receptionist: 'studio',
          dispatch: 'dsp_0123456789abcdef',
          person: 'dit_0123456789abcdef',
          state: 'drafted',
          skip_reason: null,
          reply: 'rpl_0123456789abcdef',
          send: 'on_approval',
          next: 'cardea replies show studio rpl_0123456789abcdef',
        };
      if (op.name === 'quarantine.add') return { id: 'qrn_0000000000000001', state: 'quarantined', created: true };
      if (op.name === 'where.service.remove') {
        return { removed: true, lines: ['Stopped and removed the systemd user service on this machine.'] };
      }
      if (op.name === 'brief.daily.set') {
        return {
          settings: {
            on: true,
            destination: { kind: 'channel', receptionist: 'studio', connection: 'channel.slack' },
            time: '08:00',
            zone: 'UTC',
            missed: 'late',
            empty: 'send',
            include_text: false,
          },
        };
      }
      if (op.name === 'update.mode' || op.name === 'update.window') {
        return { mode: 'notify', source: 'github:mdostal/cardea', meetingWindowMinutes: 90, tokenStored: false };
      }
      if (op.name === 'update.send') {
        return {
          outcome: 'already_there',
          host: 'cardea-box',
          version: '1.2.0',
          lines: ['cardea-box already has Cardea 1.2.0.'],
        };
      }
      throw new Error(`Add sample output for ${op.name}`);
    },
  };
  return {
    registry: createOperationRegistry([wrapped]),
    getRuns: () => runs,
  };
}

describe('control/confirm (B6b.7)', () => {
  it('confirm field must equal the described change', async () => {
    expect(CONFIRM_OPS.length).toBeGreaterThan(0);

    for (const op of CONFIRM_OPS) {
      const sample = SAMPLE_INPUTS[op.name];
      expect(sample, `missing sample input for ${op.name}`).toBeDefined();
      const expected = op.confirm?.describe(sample);
      expect(op.confirm?.required(sample)).toBe(true);

      // Schema extension is generated in the surface layer.
      const extended = extendInputWithConfirm(op);
      expect(extended.safeParse({ ...sample, confirm: expected }).success).toBe(true);

      const home = makeHome();
      const { registry, getRuns } = makeRecordingRegistry(op);
      const services = {} as OperationServices;

      if (op.surfaces.api) {
        const app = createOperatorServer({
          version: 'test',
          host: '127.0.0.1',
          port: 0,
          logger: captureLogger().log,
          api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
          control: createApiPlugin(registry, { home, services }),
        });
        await app.ready();

        // Wrong confirm string -> 409 naming the exact string, nothing runs.
        const wrong = await app.inject({
          method: 'POST',
          url: `/api/v1/operations/${op.name}`,
          headers: bearer(TOKEN),
          payload: { ...sample, confirm: `${expected} (wrong)` },
        });
        expect(wrong.statusCode, op.name).toBe(409);
        const wrongBody = wrong.json() as { error: { code: string; message: string } };
        expect(wrongBody.error.code).toBe('confirm_required');
        expect(wrongBody.error.message).toContain(expected);
        expect(getRuns()).toBe(0);

        // Exact confirm string -> 200 and runs once.
        const right = await app.inject({
          method: 'POST',
          url: `/api/v1/operations/${op.name}`,
          headers: bearer(TOKEN),
          payload: { ...sample, confirm: expected },
        });
        expect(right.statusCode, op.name).toBe(200);
        expect(getRuns()).toBe(1);
        await app.close();
      }

      if (op.surfaces.mcp) {
        const runsBeforeMcp = getRuns();
        const mcp = createMcpServer(registry, { home, services }, { scope: 'full' });

        // Wrong confirm string -> confirm_required naming the exact string.
        const wrong = await mcp.callTool(op.name, { ...sample, confirm: 'not-the-right-string' });
        expect(wrong.isError, op.name).toBe(true);
        const wrongPayload = JSON.parse(wrong.content[0]?.text ?? '{}') as { error: { code: string; message: string } };
        expect(wrongPayload.error.code).toBe('confirm_required');
        expect(wrongPayload.error.message).toContain(expected);
        expect(getRuns()).toBe(runsBeforeMcp);

        // Exact confirm string -> succeeds.
        const right = await mcp.callTool(op.name, { ...sample, confirm: expected });
        expect(right.isError, op.name).toBeFalsy();
        expect(getRuns()).toBe(runsBeforeMcp + 1);
        await mcp.close();
      }
    }
  });

  it('missing confirm changes nothing', async () => {
    for (const op of CONFIRM_OPS) {
      const sample = SAMPLE_INPUTS[op.name];
      if (!sample || !op.confirm) throw new Error(`missing sample for ${op.name}`);
      const expected = op.confirm.describe(sample);
      const home = makeHome();
      const { registry, getRuns } = makeRecordingRegistry(op);
      const services = {} as OperationServices;

      if (op.surfaces.api) {
        const app = createOperatorServer({
          version: 'test',
          host: '127.0.0.1',
          port: 0,
          logger: captureLogger().log,
          api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
          control: createApiPlugin(registry, { home, services }),
        });
        await app.ready();

        const res = await app.inject({
          method: 'POST',
          url: `/api/v1/operations/${op.name}`,
          headers: bearer(TOKEN),
          payload: sample,
        });
        expect(res.statusCode, op.name).toBe(409);
        const body = res.json() as { error: { code: string; message: string } };
        expect(body.error.code).toBe('confirm_required');
        expect(body.error.message).toContain(expected);
        expect(getRuns()).toBe(0);
        await app.close();
      }

      if (op.surfaces.mcp) {
        const mcp = createMcpServer(registry, { home, services }, { scope: 'full' });
        const res = await mcp.callTool(op.name, sample);
        expect(res.isError, op.name).toBe(true);
        const body = JSON.parse(res.content[0]?.text ?? '{}') as { error: { code: string; message: string } };
        expect(body.error.code).toBe('confirm_required');
        expect(body.error.message).toContain(expected);
        expect(getRuns()).toBe(0);
        await mcp.close();
      }
    }
  });
});
