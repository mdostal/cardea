// B6b.10: every mutating operation (generated from the registry) writes an audit row with `via`
// equal to `cli`, `api` or `mcp` and no value or secret; approval audit kinds copy `requesting_surface` into `via`.
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createApprovalStore } from '../../src/control/approvals/store.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import { createOperationRegistry } from '../../src/operations/registry.js';
import type { AnyOperation, OperationServices } from '../../src/operations/types.js';
import { openStore } from '../../src/store/sqlite.js';
import { INSTANCE_DB, openSystemStore, REGISTRY_APPLICATION_ID } from '../../src/store/system-store.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { makeHome, onCleanup } from '../store/fixtures.js';

const MUTATING_OPS: readonly AnyOperation[] = operations.operations.filter(
  (op) => op.mutates && op.name !== 'init' && op.name !== 'receptionist.add',
);

const KNOWLEDGE_ENTRY = {
  id: 'opening-hours',
  kind: 'faq',
  title: 'Opening hours',
  body: 'Weekdays, nine to five.',
  tags: [],
  public: false,
  level: 'private',
  provenance: 'operator',
  import_file: null,
  updated_at: '2026-01-01T00:00:00.000Z',
};
const CONTACT = {
  kind: 'person',
  name: 'Sam Example',
  email: 'sam@example.com',
  phone: null,
  domain: null,
  relations: [],
};

const LINKEDIN_DRAFT = {
  id: 'rpl_000000000001',
  session_id: 'sess-1',
  channel_id: 'channel.linkedin-paste',
  thread_id: 'thread-1',
  contact_id: 'contact-1',
  state: 'held',
  draft_text: 'Hello',
  edited_text: null,
  sent_text: null,
  created_at: '2026-12-14T10:00:00.000Z',
  updated_at: '2026-12-14T10:00:00.000Z',
  expires_at: '2026-12-21T10:00:00.000Z',
  sent_at: null,
  dropped_at: null,
  drop_reason: null,
  review_state: null,
  review_request_id: null,
  review_outcome: null,
  review_note: null,
  review_at: null,
  stop_reason: null,
  send_unknown: false,
  kept_here: false,
};

const EXISTING_LINE = {
  number: '+14155550111',
  label: 'Old office',
  carrier: 'gsm',
  state: 'forward_verified',
  last_test_at: '2026-12-14T10:00:00.000Z',
  last_test_result: 'reached',
  verified_by: 'forward',
};

/** Minimal valid input + output for each mutating operation so the parameterised test covers every one. */
const TEST_CALL_BRIEF = {
  id: 'tc_000000000001',
  created_at: '2026-12-22T10:00:00.000Z',
  starts_at: '2026-12-29T10:00:00Z',
  minutes: 15,
  booking_id: 'bk_000000000001',
  items: [{ id: 'human', try: 'Ask whether it is a person.', expect: 'It says it is an AI receptionist.' }],
  pass_numbers: ['70 or more of 100 overall, and no area under 50.'],
  news: ['This is the first test call.'],
  last_score: null,
  went_ahead: null,
  result: null,
};

const SETUP_CHAT = {
  chat_id: 'setup-000000000000000001',
  state: 'open',
  waiting: false,
  lines: [],
  draft: { company: null, assistants: [], roles: [], later: [] },
  missing: ['an assistant'],
  ready: false,
  model: { ready: false, provider: null, name: null, command: 'cardea setup model', problem: null },
  made: [],
};

const SUGGESTION_ID = 'vs_000000000000000000000001';

/** A placeholder answer of value.suggestion.confirm/change/drop. */
const SHARE_ID = '0123456789abcdef';
const SHARE_HASH = 'a'.repeat(64);

function suggestionAnswer(state: string, assigned: 'assistant' | null) {
  const to = assigned === null ? null : { role: 'studio', assistant: 'ada' };
  return {
    suggestion: {
      id: SUGGESTION_ID,
      item: 'booking',
      connection: 'calcom',
      item_id: 'booking-1',
      kind: 'buy',
      score: 40,
      rating_version: 1,
      policy_revision: 0,
      proposed: 'assistant',
      proposed_to: { role: 'studio', assistant: 'ada' },
      waits: false,
      told: false,
      state,
      assigned,
      assigned_to: to,
      rating: null,
      created_at: '2026-12-25T00:00:00.000Z',
      answered_at: '2026-12-25T00:01:00.000Z',
    },
    in_force: assigned === null ? null : { outcome: assigned, assigned_to: to, state },
    meetings: [],
  };
}

const PUBLIC_ADDRESS = {
  url: null,
  wanted: 'https://calls.example.org',
  state: 'dns_missing',
  records: [],
  found: [],
  certificates: true,
  lines: [],
};

const FIXTURES: Record<string, { input: Record<string, unknown>; output: Record<string, unknown> | unknown[] }> = {
  init: {
    input: { receptionist: 'studio', brand: 'Example Studio', blurb: 'Test receptionist' },
    output: { home: '/tmp/home', receptionist: 'studio', created: ['home'], existed: [], next: 'cardea start' },
  },
  'receptionist.add': {
    input: { slug: 'studio', brand: 'Example Studio', blurb: 'Test receptionist' },
    output: { slug: 'studio', recovered: false, next: 'cardea start' },
  },
  'setup.apply': {
    input: { slug: 'studio', answers: {} },
    output: { slug: 'studio', changed: false, summary: 'No changes.' },
  },
  'scenario.apply': {
    input: { scenario: 'brand: Example\nreceptionists: [{slug: front, levels: [public]}]' },
    output: { next: 'cardea receptionist list' },
  },
  'settings.set': {
    input: { slug: 'studio', key: 'type', value: 'full' },
    output: {
      receptionist: 'studio',
      setting: 'type',
      changed: true,
      revision: 2,
      next: 'cardea settings show studio',
    },
  },
  'settings.forward.set': {
    input: { slug: 'studio', targets: [{ label: 'Alex', number: '+14155550123' }] },
    output: {
      receptionist: 'studio',
      setting: 'handover.targets',
      changed: true,
      revision: 2,
      next: 'cardea settings forward list studio',
    },
  },
  'settings.rules.set': {
    input: { slug: 'studio', block: 'answers', never_say_add: 'home address' },
    output: {
      receptionist: 'studio',
      setting: 'response_rules.answers',
      changed: true,
      revision: 2,
      next: 'cardea settings rules show studio',
    },
  },
  'settings.adapter': {
    input: { slug: 'studio', capability: 'memory', adapter: 'memory.builtin' },
    output: {
      receptionist: 'studio',
      setting: 'adapters.memory',
      changed: true,
      revision: 2,
      next: 'cardea settings show studio',
    },
  },
  'settings.wizard': {
    input: { slug: 'studio', capability: 'memory' },
    output: {
      receptionist: 'studio',
      capability: 'memory',
      adapter: 'memory.builtin',
      changed: true,
      revision: 2,
      next: 'cardea settings show studio',
    },
  },
  'settings.install.set': {
    input: { key: 'public_base_url', value: 'https://calls.example.com' },
    output: { setting: 'public_base_url', changed: true, next: 'cardea settings install show' },
  },
  'setup.prepare': {
    input: {},
    output: { home: 'home', created: ['registry'], existed: ['home'], next: 'cardea setup overview' },
  },
  'setup.talk.start': {
    input: {},
    output: {
      slug: 'setup-helper',
      interview: 'setup-1',
      resumed: false,
      finished: false,
      needs_model: false,
      made: true,
    },
  },
  'setup.chat.start': { input: {}, output: SETUP_CHAT },
  'setup.chat.say': { input: { text: 'Call it Nova' }, output: SETUP_CHAT },
  'setup.chat.edit': { input: { what: 'assistant', name: 'Nova' }, output: SETUP_CHAT },
  'setup.chat.finish': { input: {}, output: SETUP_CHAT },
  'setup.chrome': { input: {}, output: { message: 'Installed Google Chrome Stable.' } },
  'doctor.fix': {
    input: {},
    output: [{ level: 'ok', message: 'studio: the public knowledge was up to date (0 entries).' }],
  },
  'token.rotate': {
    input: { confirm: 'rotate', scope: 'read' },
    output: { rotated: true, tokenId: 'tok-new-1' },
  },
  'messages.mark_read': {
    input: { slug: 'studio', id: 'msg-1' },
    output: { id: 'msg-1', read_at: '2026-01-01T00:00:00.000Z', changed: true },
  },
  'calls.recording.stop': {
    input: { slug: 'studio', session_id: 'call-1' },
    output: { session_id: 'call-1', recording: 'stopped', changed: true },
  },
  'calls.recording.start': {
    input: { slug: 'studio', session_id: 'call-1' },
    output: { session_id: 'call-1', recording: 'recording' },
  },
  'calls.review': {
    input: { slug: 'studio', id: 'call-1', rating: 'good', note: 'Solid call.', tags: ['tone'] },
    output: {
      review: {
        call_id: 'call-1',
        rating: 'good',
        note: 'Solid call.',
        tags: ['tone'],
        areas: {},
        reviewed_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
      },
    },
  },
  'intake.apply': {
    input: { slug: 'studio', name: 'first-interview' },
    output: {
      created: [{ id: 'one', slug: 'front-desk' }],
      skipped: [],
      connections: [],
      test_calls: [
        {
          receptionist: 'front-desk',
          rehearsal: null,
          why: 'Choose a judge model first.',
          offer: { items: [], book: 'cardea meetings test-call front-desk' },
        },
      ],
      next: 'cardea start',
    },
  },
  'intake.rehearse': {
    input: { slug: 'studio' },
    output: {
      receptionist: 'studio',
      rehearsal: {
        callers: [{ kind: 'good_fit', score: 80 }],
        score: 80,
        areas: [{ area: 'answering', score: 80 }],
        floors: [],
        rounds: 0,
        applied: 0,
        proposed: 0,
        held: [],
        at_bar: true,
        weak: [],
      },
      offer: { items: [], book: 'cardea meetings test-call studio' },
      next: 'cardea meetings test-call studio',
    },
  },
  'intake.note': {
    input: { slug: 'studio', name: 'first-interview', item: 'business', value: 'A bicycle repair shop' },
    output: { item: 'business', about: null, written: true },
  },
  'intake.remove': {
    input: { slug: 'studio', name: 'first-interview' },
    output: { name: 'first-interview', removed: true },
  },
  'calls.review.export': {
    input: { slug: 'studio', id: 'call-1' },
    output: {
      call_id: 'call-1',
      file: null,
      written: false,
      fixture: '{"name":"reviewed call call-1","caller":[],"model":[],"expect":{"outcome":"ended"}}\n',
      replay: { met: true, failures: [] },
    },
  },
  'calls.improve': {
    input: { slug: 'studio', id: 'call-1' },
    output: {
      call_id: 'call-1',
      receptionist: 'studio',
      applied: [],
      proposed: [
        {
          proposal: 'p1',
          setting: 'improve.style_notes',
          kind: 'style_notes',
          area: 'moving_on',
          from: 52,
          to: 66,
          before: null,
          after: '["Keep each reply short."]',
          why: 'Shorter replies kept the caller on track.',
        },
      ],
      held: null,
      dropped: [{ setting: 'persona.examples', why: 'not_better' }],
      rounds: 1,
      spent_cents: 2,
      stopped: 'no_change',
      model: 'llm.example/strong-1',
      next: 'cardea calls improve-list --slug studio',
    },
  },
  'calls.improve.accept': {
    input: { slug: 'studio', proposal: 'p1' },
    output: { receptionist: 'studio', proposal: 'p1', version: 'v1', next: 'cardea calls improve-undo v1' },
  },
  'calls.improve.undo': {
    input: { slug: 'studio', version: 'v1' },
    output: { receptionist: 'studio', version: 'v1', next: 'cardea calls improve-list' },
  },
  'calls.improve.apply': {
    input: { slug: 'studio', changes: [{ key: 'persona.purpose', after: 'Book a first call.' }] },
    output: {
      receptionist: 'studio',
      version: 'v1',
      settings: ['persona.purpose'],
      next: 'cardea calls improve-undo v1',
    },
  },
  'calls.actions.send': {
    input: { slug: 'studio', id: 'call-1' },
    output: { call_id: 'call-1', sent: 2, to: 'https://pipeline.example', delivery: 'call-actions-0123' },
  },
  'calls.items.tick': {
    input: { slug: 'studio', id: 'call-1', index: 0 },
    output: { call_id: 'call-1', index: 0, done: true, done_at: '2026-01-01T00:00:00.000Z', changed: true },
  },
  'calls.label': {
    input: { slug: 'studio', id: 'call-1', label: 'spam' },
    output: { call_id: 'call-1', label: 'spam', archived: false, archived_at: null, changed: true },
  },
  'calls.archive': {
    input: { slug: 'studio', id: 'call-1' },
    output: { call_id: 'call-1', label: null, archived: true, archived_at: '2026-01-01T00:00:00.000Z', changed: true },
  },
  'calls.judge': {
    input: { slug: 'studio', id: 'call-1' },
    output: {
      call_id: 'call-1',
      score: {
        score: 33,
        before_floors: 33,
        judge_model: 'llm.example/strong-1',
        judged_at: '2026-01-01T00:00:00.000Z',
        floors: [],
        areas: [{ area: 'manner', weight: 5, score: 30, measured: 30, marks: [] }],
        facts: {
          reply_seconds_median: 1.1,
          reply_seconds_slowest: 1.2,
          replies: 1,
          echoing_replies: 0,
          opening_seconds: null,
          opening_repeats: 0,
          questions_asked: 0,
          offers: 0,
          knowledge_used: 0,
          questions_heard: 0,
          unanswered_questions: 0,
          end_requests_refused: 0,
          seconds_to_close: null,
        },
        dropped: 0,
      },
    },
  },
  'calls.live.say': {
    input: { slug: 'studio', session_id: 'call-1', line: 'One moment please.' },
    output: { session_id: 'call-1', spoken: true, mode: 'model' },
  },
  'calls.live.take': {
    input: { slug: 'studio', session_id: 'call-1' },
    output: { session_id: 'call-1', mode: 'operator' },
  },
  'calls.live.release': {
    input: { slug: 'studio', session_id: 'call-1' },
    output: { session_id: 'call-1', mode: 'model' },
  },
  'calls.live.forward': {
    input: { slug: 'studio', session_id: 'call-1' },
    output: { session_id: 'call-1', target_id: 'operator', simulated: false },
  },
  'calls.live.end': {
    input: { slug: 'studio', session_id: 'call-1' },
    output: { session_id: 'call-1', ended: true, changed: true },
  },
  'numbers.buy': {
    input: { slug: 'studio', country: 'US', number: '+14155550100' },
    output: { receptionist: 'studio', number: '+14155550100', how: 'bought', next: 'cardea numbers bind studio' },
  },
  'numbers.bind': {
    input: { slug: 'studio' },
    output: { receptionist: 'studio', number: '+14155550100', bound: 'now', next: 'cardea start' },
  },
  'numbers.existing.add': {
    input: { slug: 'studio', number: '+14155550111', label: 'Old office' },
    output: {
      receptionist: 'studio',
      added: true,
      line: {
        ...EXISTING_LINE,
        state: 'forward_pending',
        last_test_at: null,
        last_test_result: null,
        verified_by: null,
      },
      steps: ['Forward every call to +14155550100.'],
      next: 'cardea numbers existing verify studio +14155550111',
    },
  },
  'numbers.existing.verify': {
    input: { slug: 'studio', number: '+14155550111', from: '+14155550122' },
    output: {
      receptionist: 'studio',
      line: { ...EXISTING_LINE, state: 'forward_pending', last_test_result: null, verified_by: null },
      result: 'waiting',
      detail: 'The forwarding test for +14155550111 is open for 3 minutes.',
      next: ['Now call +14155550111 from +14155550122.'],
    },
  },
  'numbers.existing.retire': {
    input: { slug: 'studio', number: '+14155550111' },
    output: {
      receptionist: 'studio',
      line: { ...EXISTING_LINE, state: 'retired' },
      next: 'Keep the old line’s forward on; cancel only plans you no longer need at the old carrier.',
    },
  },
  'phone.setup': {
    input: { slug: 'studio' },
    output: { receptionist: 'studio', state: 'ready', lines: ['Phone ready.'] },
  },
  'talk.start': {
    input: { slug: 'studio' },
    output: { session_id: 'sess-1', opening_line: 'Hello.' },
  },
  'talk.say': {
    input: { session_id: 'sess-1', text: 'Hi' },
    output: { session_id: 'sess-1', replies: ['Hello.'], outcome: null },
  },
  'talk.end': {
    input: { session_id: 'sess-1' },
    output: { session_id: 'sess-1', outcome: { kind: 'ended', why: 'operator' } },
  },
  'try.start': {
    input: { slug: 'studio' },
    output: {
      session_id: 'try-1',
      opening_line: 'Hello.',
      suggested_line: 'what can you do?',
      sound: { fillers: true, chattiness: 'normal' },
    },
  },
  'try.say': {
    input: { session_id: 'try-1', text: 'Hi' },
    output: {
      session_id: 'try-1',
      replies: ['Hello.'],
      tuned: null,
      refused: null,
      ended: false,
      sound: { fillers: true, chattiness: 'normal' },
    },
  },
  'try.end': {
    input: { session_id: 'try-1' },
    output: { session_id: 'try-1', to_keep: [] },
  },
  'rules.try': {
    input: { slug: 'studio', scenario: 'pushy_seller' },
    output: {
      scenario: 'pushy_seller',
      words: 'A seller who pushes for a yes.',
      opening_line: 'Hello.',
      turns: [{ caller: 'Can we sign today?', replies: ['Could you send a one-page summary?'] }],
      outcome: null,
    },
  },
  'ui.sessions.revoke': {
    input: { id: 'ui_0123456789abcdef' },
    output: { revoked: true, id: 'ui_0123456789abcdef' },
  },
  'ui.push.key': {
    input: {},
    output: { public_key: `B${'A'.repeat(86)}` },
  },
  'ui.push.subscribe': {
    input: {
      session: 'ui_0123456789abcdef',
      endpoint: 'https://push.example.test/send/1',
      keys: { p256dh: `B${'A'.repeat(86)}`, auth: 'A'.repeat(22) },
    },
    output: { subscribed: true, session: 'ui_0123456789abcdef' },
  },
  'ui.push.unsubscribe': {
    input: { session: 'ui_0123456789abcdef' },
    output: { unsubscribed: true, session: 'ui_0123456789abcdef' },
  },
  'receptionist.backup': {
    input: { slug: 'studio', to: '/tmp/backups' },
    output: {
      slug: 'studio',
      backupDir: '/tmp/backups/studio-2026-01-01',
      manifest: {
        cardeaVersion: '0.1.0',
        slug: 'studio',
        createdAt: '2026-01-01T00:00:00.000Z',
        schemaVersion: '0007',
        rowCounts: {},
        adapterIds: [],
        requiredSecrets: [],
        excluded: [],
      },
      statement: { erased: [], notErased: [], summary: '' },
    },
  },
  'receptionist.restore': {
    input: { from: '/tmp/backups/studio-2026-01-01', as: 'studio-copy' },
    output: { slug: 'studio-copy', state: 'blocked', requiredSecrets: [], next: 'cardea doctor' },
  },
  'receptionist.remove': {
    input: { slug: 'studio', now: true },
    output: {
      slug: 'studio',
      counts: { calls: 0, messages: 0, turns: 0, events: 0 },
      providerRecordings: 0,
      routeBindingsRemoved: 0,
      contactProposalsRemoved: 0,
      secretsPurged: [],
      secretsKept: [],
      callsNotKept: [],
      statement: { erased: [], notErased: [], summary: '' },
    },
  },
  'outreach.mark': { input: { slug: 'studio', person: 'guest@example.com' }, output: { marked: true } },
  'outreach.unmark': { input: { slug: 'studio', person: 'guest@example.com' }, output: { marked: false } },
  'dispatch.submit': {
    input: {
      slug: 'studio',
      list: {
        source: 'pipeline-one',
        channel: 'email',
        reason: 'A follow-up on the proposal we sent',
        subject: 'The proposal',
        wording: 'Hello {name}, a follow-up on the proposal.',
        people: [{ ref: 'p1', name: 'Quinn Harper', address: 'quinn@northbridge-partners.example' }],
      },
    },
    output: {
      receptionist: 'studio',
      dispatch: 'dsp_0123456789abcdef',
      created: true,
      people: 1,
      work: { drafted: 0, follow_ups: 0, skipped: 0, waiting: 1, sent: 0, webhook_delivered: 0, webhook_failed: 0 },
      next: 'cardea dispatch show studio dsp_0123456789abcdef',
    },
  },
  'dispatch.cancel': {
    input: { slug: 'studio', id: 'dsp_0123456789abcdef' },
    output: { id: 'dsp_0123456789abcdef', cancelled: 1, dropped_drafts: 0 },
  },
  'dispatch.one_pager': {
    input: { slug: 'studio', to: 'quinn@northbridge-partners.example' },
    output: {
      receptionist: 'studio',
      dispatch: 'dsp_0123456789abcdef',
      person: 'dit_0123456789abcdef',
      state: 'drafted',
      skip_reason: null,
      reply: 'rpl_0123456789abcdef',
      send: 'on_approval',
      next: 'cardea replies show studio rpl_0123456789abcdef',
    },
  },
  'dispatch.work': {
    input: { slug: 'studio' },
    output: { drafted: 0, follow_ups: 0, skipped: 0, waiting: 0, sent: 0, webhook_delivered: 0, webhook_failed: 0 },
  },
  'operator.update.set': {
    input: { headline: 'The page is up.', done: [], stuck: [], next: [] },
    output: { set_at: '2026-12-27T12:00:00.000Z' },
  },
  'operator.call.start': {
    input: {},
    output: { call: 'call-1', state: 'ringing' },
  },
  'outcomes.add': {
    input: { slug: 'studio', person: 'dit_0123456789abcdef', kind: 'booked' },
    output: { person: 'dit_0123456789abcdef', kind: 'booked', recorded: true, state: 'closed' },
  },
  'dispatch.webhook.set': {
    input: { slug: 'studio', url: 'https://hooks.example.com/cardea' },
    output: { url: 'https://hooks.example.com/cardea', next: 'cardea dispatch webhook secret studio' },
  },
  'dispatch.webhook.clear': { input: { slug: 'studio' }, output: { cleared: true } },
  'threads.owner.set': {
    input: { slug: 'studio', thread: 'thread1', owner: 'operator' },
    output: { receptionist: 'studio', connection: 'channel.gmail', owner: 'operator', from: 'none', changed: true },
  },
  'trust.promote': {
    input: { slug: 'studio', route: 'request_context_first', kind: 'text' },
    output: { promoted: true },
  },
  'trust.demote': {
    input: { slug: 'studio', route: 'request_context_first', kind: 'text' },
    output: { promoted: false },
  },
  'quarantine.add': {
    input: { slug: 'studio', thread: 'thread1' },
    output: { id: 'qrn_0000000000000001', state: 'quarantined', created: true },
  },
  'quarantine.release': {
    input: { slug: 'studio', id: 'qrn_0000000000000001' },
    output: { id: 'qrn_0000000000000001', state: 'released' },
  },
  'handover.in': {
    input: { slug: 'studio', source: 'gigradar', email: 'guest@example.com', asked_for: 'Intro call' },
    output: {
      handover: {
        id: 'ho_00000000-0000-0000-0000-000000000001',
        source: 'gigradar',
        contact_id: 'ct_000000000000000000000003',
        person_name: '',
        person_email: 'guest@example.com',
        person_phone: null,
        person_profile: null,
        thread: [],
        asked_for: 'Intro call',
        status: 'waiting',
        outcome: null,
        outcome_reason: null,
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
      },
      contact_level: {
        contact_id: 'ct_000000000000000000000003',
        person_name: '',
        level: 'public',
        reason: 'Handed over by gigradar: Intro call',
        handover_id: 'ho_00000000-0000-0000-0000-000000000001',
        handover_source: 'gigradar',
        handover_status: 'waiting',
        updated_at: '2026-01-01T00:00:00.000Z',
      },
    },
  },
  'handover.out': {
    input: {
      slug: 'studio',
      id: 'ho_00000000-0000-0000-0000-000000000001',
      outcome: 'approved',
      reason: 'Screened and approved',
      level: 'role',
    },
    output: {
      handover: {
        id: 'ho_00000000-0000-0000-0000-000000000001',
        source: 'gigradar',
        contact_id: 'ct_000000000000000000000003',
        person_name: '',
        person_email: 'guest@example.com',
        person_phone: null,
        person_profile: null,
        thread: [],
        asked_for: 'Intro call',
        status: 'handed_back',
        outcome: 'approved',
        outcome_reason: 'Screened and approved',
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
      },
      contact_level: {
        contact_id: 'ct_000000000000000000000003',
        person_name: '',
        level: 'role',
        reason: 'Screened and approved',
        handover_id: 'ho_00000000-0000-0000-0000-000000000001',
        handover_source: 'gigradar',
        handover_status: 'handed_back',
        updated_at: '2026-01-01T00:00:00.000Z',
      },
    },
  },
  'contacts.levels.set': {
    input: { slug: 'studio', email: 'guest@example.com', level: 'role', reason: 'Screened' },
    output: {
      contact_level: {
        contact_id: 'ct_000000000000000000000003',
        person_name: '',
        level: 'role',
        reason: 'Screened',
        handover_id: null,
        handover_source: null,
        handover_status: null,
        updated_at: '2026-01-01T00:00:00.000Z',
      },
    },
  },
  'a2a.peers.add': {
    input: { slug: 'studio', label: 'Example agent' },
    output: {
      receptionist: 'studio',
      peer: {
        id: 'peer_0123456789abcdef',
        state: 'waiting',
        created_at: '2026-01-01T00:00:00.000Z',
        rotated_at: null,
        removed_at: null,
      },
      lines: [],
      next: 'cardea a2a peers list studio',
    },
  },
  'a2a.peers.rotate': {
    input: { slug: 'studio', peer: 'peer_0123456789abcdef' },
    output: {
      receptionist: 'studio',
      peer: {
        id: 'peer_0123456789abcdef',
        state: 'waiting',
        created_at: '2026-01-01T00:00:00.000Z',
        rotated_at: null,
        removed_at: null,
      },
      lines: [],
      next: 'cardea a2a peers list studio',
    },
  },
  'a2a.peers.remove': {
    input: { slug: 'studio', peer: 'peer_0123456789abcdef' },
    output: {
      receptionist: 'studio',
      peer: {
        id: 'peer_0123456789abcdef',
        state: 'removed',
        created_at: '2026-01-01T00:00:00.000Z',
        rotated_at: null,
        removed_at: null,
      },
      lines: [],
      next: 'cardea a2a peers list studio',
    },
  },
  'phone_agent.publish': {
    input: { slug: 'studio' },
    output: {
      receptionist: 'studio',
      adapter: 'phone_agent.retell',
      agent_id: 'agent_example',
      created: true,
      number: null,
      attached: false,
      monitor: "Cardea's safety monitor cannot step in on calls a phone agent answers.",
      next: 'cardea phone-agent show studio',
    },
  },
  'phone_agent.remove': {
    input: { slug: 'studio' },
    output: {
      receptionist: 'studio',
      removed: true,
      agent_id: 'agent_example',
      detached: false,
      deleted: true,
      left: [],
      monitor: "Cardea's safety monitor cannot step in on calls a phone agent answers.",
    },
  },
  'contacts.identities.link': {
    input: { slug: 'studio', phone: '+15555550123', channel: 'channel.test-chat', external_id: 'U0EXAMPLE' },
    output: {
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
    },
  },
  'contacts.identities.unlink': {
    input: { slug: 'studio', account: 'ct_0123456789abcdef01234567' },
    output: {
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
    },
  },
  'contacts.import': {
    input: { slug: 'studio', file: { name: 'people.csv', text: 'Name,Email\n' } },
    output: {
      file: 'people.csv',
      format: 'csv',
      dry_run: false,
      added: { count: 0, rows: [] },
      updated: { count: 0, rows: [] },
      skipped: { count: 0, rows: [], reasons: {} },
      conflicts: { count: 0, rows: [] },
      dropped_values: { count: 0, rows: [] },
    },
  },
  'contacts.outbox.list': {
    input: { slug: 'studio' },
    output: {
      receptionist: 'studio',
      adapter: 'contacts_sink.none',
      chosen: false,
      auto_send: false,
      counts: { waiting: 0, sent: 0, dropped: 0, failed: 0 },
      proposals: [],
      next: 'cardea contacts sink show studio',
    },
  },
  'contacts.outbox.send': {
    input: { slug: 'studio', id: 'all' },
    output: {
      receptionist: 'studio',
      adapter: 'contacts_sink.none',
      sent: 0,
      failed: 0,
      results: [],
      next: 'cardea contacts outbox list studio',
    },
  },
  'contacts.outbox.drop': {
    input: { slug: 'studio', id: 'all' },
    output: { receptionist: 'studio', dropped: 0, results: [], next: 'cardea contacts outbox list studio' },
  },
  'contacts.sink.propose': {
    input: { slug: 'studio', name: 'Sam Example', email: 'sam@example.com' },
    output: {
      receptionist: 'studio',
      adapter: 'contacts_sink.none',
      status: 'not_kept',
      outbox_id: null,
      contact: 'ct_0123456789abcdef01234567',
      dedupe_ref: 'cardea:in_example:manual:manual-0123456789abcdef:ct_0123456789abcdef01234567',
      sent: { name: 'Sam Example', emails: ['sam@example.com'], phones: [] },
      one_pager_left_out: null,
      filed_with: null,
    },
  },
  'contacts.forget': {
    input: { slug: 'studio', phone: '+15555550123' },
    output: {
      receptionist: 'studio',
      found: false,
      adapter: 'memory.builtin',
      erased: {
        people: 0,
        knowledge: 0,
        memory: 0,
        calls: 0,
        turns: 0,
        events: 0,
        messages: 0,
        audit: 0,
        meetings: 0,
      },
      recordings: { deleted: 0, held_by_provider_not_erased: 0 },
      held_recording_ids: [],
      notes: [],
    },
  },
  'memory.export': {
    input: { slug: 'studio', to: '/tmp/exports/all.jsonl' },
    output: {
      receptionist: 'studio',
      file: '/tmp/exports/all.jsonl',
      nodes: 0,
      addresses: 0,
      edges: 0,
      remembered: 0,
      notes: [],
    },
  },
  'room_sound.set': {
    input: { slug: 'studio', choice: 'office' },
    output: {
      receptionist: 'studio',
      choice: 'office',
      kinds: 'home',
      level_dbfs: -46,
      own: 'any',
      changed: ['room_sound.choice'],
      next: 'cardea room_sound show studio',
    },
  },
  'room_sound.preview': {
    input: { slug: 'studio', sound: 'fan' },
    output: {
      receptionist: 'studio',
      sound: 'fan',
      name: 'fan.wav',
      level_dbfs: -46,
      voice: 'none',
      used_voice_service: false,
      seconds: 10,
      audio: null,
      file: '/tmp/preview.wav',
    },
  },
  'room_sound.upload': {
    input: { name: 'My room', audio: 'UklGRg==' },
    output: { kind: 'own', name: 'my-room.wav', seconds: 60, next: 'cardea room_sound show' },
  },
  'room_sound.remove': {
    input: { name: 'my-room' },
    output: { kind: 'own', name: 'my-room.wav', removed: true, left: 0 },
  },
  'room_sound.add': {
    input: { file: 'room.wav', kind: 'home' },
    output: { kind: 'home', name: 'room.wav', seconds: 3, next: 'cardea room_sound show' },
  },
  'retention.run': {
    input: { slug: 'studio' },
    output: {
      receptionist: 'studio',
      dry_run: false,
      periods: { transcripts_days: null, contacts_days: null, recordings_days: null },
      transcripts: { calls: 0, turns: 0, events: 0 },
      recordings: { due: 0, deleted: 0, held_by_provider_not_erased: 0 },
      contacts: { people: 0, calls: 0, messages: 0 },
      meetings: { keep_days: 30, deleted: 0 },
      notes: [],
    },
  },
  'receptionist.release': {
    input: { slug: 'studio', step: 'finish' },
    output: { slug: 'studio', step: 'finish', live: 0, sessions: [] },
  },
  'channels.connect': {
    input: { slug: 'studio', adapter: 'channel.test-chat' },
    output: {
      receptionist: 'studio',
      adapter: 'channel.test-chat',
      changed: true,
      revision: 2,
      lines: [],
      next: 'cardea channels list studio',
    },
  },
  'storage.backup': {
    input: {},
    output: { stamp: '2026-12-18T03-00-00Z', backupsCopied: 1, recordingsCopied: 0, receptionists: ['studio'] },
  },
  'storage.connect': {
    input: { repository: 's3:https://s3.example.com/bucket/cardea' },
    output: { adapter: 'storage.restic', lines: [], next: 'cardea storage backup' },
  },
  'channels.audience': {
    input: { slug: 'studio', adapter: 'channel.test-chat', audience: 'operator_only' },
    output: {
      receptionist: 'studio',
      adapter: 'channel.test-chat',
      changed: true,
      revision: 2,
      lines: [],
      next: 'cardea channels list studio',
    },
  },
  'channels.disconnect': {
    input: { slug: 'studio', adapter: 'channel.test-chat' },
    output: {
      receptionist: 'studio',
      adapter: 'channel.test-chat',
      changed: true,
      revision: 2,
      lines: [],
      next: 'cardea channels list studio',
    },
  },
  'meetings.tool': {
    input: { slug: 'studio', id: 'meeting-1', action: 'remove_recorders' },
    output: { result: 'cleared' },
  },
  'meetings.admit': {
    input: { slug: 'studio', id: 'meeting-1', name: 'Guest' },
    output: { id: 'meeting-1', state: 'in_meeting', changed: true },
  },
  'meetings.approve': {
    input: { slug: 'studio', id: 'meeting-1' },
    output: { id: 'meeting-1', state: 'scheduled', changed: true },
  },
  'meetings.decline': {
    input: { slug: 'studio', id: 'meeting-1' },
    output: { id: 'meeting-1', state: 'declined', changed: true },
  },
  'meetings.join': {
    input: { slug: 'studio', way_in: 'https://example.zoom.us/j/00000000000' },
    output: { id: 'meeting-1', state: 'joining', changed: true },
  },
  'meetings.here': {
    input: { slug: 'studio', id: 'meeting-1' },
    output: { id: 'meeting-1', state: 'in_meeting', changed: true },
  },
  'meetings.leave': {
    input: { slug: 'studio', id: 'meeting-1' },
    output: { id: 'meeting-1', state: 'ended', changed: true },
  },
  'meetings.mode': {
    input: { slug: 'studio', id: 'meeting-1', mode: 'networking' },
    output: { id: 'meeting-1', mode: 'networking', changed: true },
  },
  'meetings.cover.reply': {
    input: { slug: 'studio', id: 'meeting-1', answer: 'start_now' },
    output: { id: 'meeting-1', phase: 'hosting', starts_at: '2026-12-24T10:05:00.000Z', waits_left: 3 },
  },
  'meetings.cover.say': {
    input: { slug: 'studio', id: 'meeting-1', say: 'late' },
    output: { id: 'meeting-1', say: 'late', running: false },
  },
  'meetings.cover': {
    input: { slug: 'studio', id: 'meeting-1', mode: 'notes' },
    output: {
      cover: { id: 'meeting-1', mode: 'notes', mode_from: 'meeting', after_minutes: 5, after_minutes_from: 'role' },
      changed: true,
    },
  },
  'meetings.companion.slack.set': {
    input: { slug: 'studio', destination: 'U0000001' },
    output: { user: 'U0000001', channel: 'D0000001', expires_at: '2026-12-25T10:10:00.000Z', next: 'cardea doctor' },
  },
  'meetings.companion.slack.verify': {
    input: { slug: 'studio' },
    output: { user: 'U0000001', channel: 'D0000001', verified: true },
  },
  'meetings.companion.slack.clear': { input: { slug: 'studio' }, output: { cleared: true } },
  'meetings.companion.reply': {
    input: { slug: 'studio', id: 'meeting-1', reply: 'stay_quiet' },
    output: { id: 'meeting-1', reply: 'stay_quiet', quiet: true, message: 'Staying quiet for the rest of this call.' },
  },
  'meetings.companion.reply.ask': {
    input: { slug: 'studio', id: 'meeting-1', topic: 'pricing' },
    output: { id: 'meeting-1', reply: 'ask_about', quiet: false, held: true, message: 'Held until it may speak.' },
  },
  'meetings.companion.reply.say': {
    input: { slug: 'studio', id: 'meeting-1', line: 'One moment, please.' },
    output: { id: 'meeting-1', reply: 'say', quiet: false, message: 'Said in the room.' },
  },
  'screen.point.hide': {
    input: { slug: 'studio', id: 'meeting-1', point: 'p1' },
    output: { point: 'p1', hidden: true, pinned: false },
  },
  'screen.point.pin': {
    input: { slug: 'studio', id: 'meeting-1', point: 'p1', undo: true },
    output: { point: 'p1', hidden: false, pinned: false },
  },
  'meetings.companion.room_line.approve': {
    input: { slug: 'studio', id: 'meeting-1', line_id: 'r1' },
    output: { id: 'meeting-1', line_id: 'r1' },
  },
  'meetings.companion': {
    input: { slug: 'studio', id: 'meeting-1', companion: 'on' },
    output: { id: 'meeting-1', companion: 'on', source: 'meeting', room: 'voice', changed: true },
  },
  'meetings.intro.approve': {
    input: { slug: 'studio', id: 'meeting-1' },
    output: { id: 'meeting-1', posted: true },
  },
  'meetings.intro.decline': {
    input: { slug: 'studio', id: 'meeting-1' },
    output: { id: 'meeting-1', posted: false },
  },
  'meetings.start': {
    input: { slug: 'studio', title: 'Standup' },
    output: { id: 'meeting-1', starts_at: '2026-01-01T00:00:00.000Z' },
  },
  'meetings.capture.start': {
    input: { slug: 'studio', id: 'meeting-1', notice: 'chat' },
    output: {
      id: 'meeting-1',
      capture: 'capture-1',
      tracks: 'room_and_mic',
      source: 'pipewire',
      notice: 'chat',
      notice_at: '2026-01-01T00:00:00.000Z',
      transcribing: true,
      audio_kept: false,
    },
  },
  'meetings.capture.stop': {
    input: { slug: 'studio', id: 'meeting-1' },
    output: { id: 'meeting-1', capture: 'capture-1', stopped: true, reason: 'done' },
  },
  'meetings.fallback.report': {
    input: { slug: 'studio', id: 'meeting-1' },
    output: {
      id: 'meeting-1',
      signal: 'reported_removed',
      objection: true,
      offered_at: '2026-01-01T00:00:00.000Z',
      answer: null,
      answered_at: null,
      offer: 'The offer.',
      offered: true,
    },
  },
  'meetings.fallback.dismiss': {
    input: { slug: 'studio', id: 'meeting-1' },
    output: {
      id: 'meeting-1',
      signal: 'reported_removed',
      objection: true,
      offered_at: '2026-01-01T00:00:00.000Z',
      answer: 'dismissed',
      answered_at: '2026-01-01T00:00:00.000Z',
      offer: null,
      offered: false,
    },
  },
  'meetings.transcript.fetch': {
    input: { slug: 'studio', id: 'meeting-1' },
    output: {
      receptionist: 'studio',
      meeting: 'meeting-1',
      state: 'waiting',
      says: 'Looking for it.',
      stays: null,
      tries: 0,
      next_at: null,
      until: null,
      lines: null,
      call_id: null,
      can_ask: true,
      can_switch: false,
    },
  },
  'meetings.transcript.auto': {
    input: { slug: 'studio', id: 'meeting-1', state: 'on' },
    output: { receptionist: 'studio', meeting: 'meeting-1', state: 'on', says: 'Google writes one.' },
  },
  'meetings.chat.live': {
    input: {
      slug: 'studio',
      id: 'meeting-1',
      panel: { room: 'abc-defg-hij', messages: [{ author: 'Guest', at: '2026-01-01T00:00:00.000Z', text: 'Hello' }] },
    },
    output: { added: 1 },
  },
  'meetings.contacts.extract': { input: { slug: 'studio', id: 'meeting-1' }, output: { added: 1, incomplete: false } },
  'meetings.contacts.approve': {
    input: { slug: 'studio', id: 'meeting-1', contact: 'draft-1' },
    output: { id: 'draft-1', state: 'draft' },
  },
  'meetings.contacts.reject': {
    input: { slug: 'studio', id: 'meeting-1', contact: 'draft-1' },
    output: { id: 'draft-1', state: 'draft' },
  },
  'meetings.contacts.edit': {
    input: { slug: 'studio', id: 'meeting-1', contact: 'draft-1', field: 'role', value: 'Designer' },
    output: { id: 'draft-1', state: 'draft' },
  },
  'meetings.followup.build': {
    input: { slug: 'studio', id: 'meeting-1' },
    output: { people: 1, fits: 0, incomplete: false },
  },
  'meetings.chat.import': {
    input: { slug: 'studio', chat: { name: 'chat.txt', text: 'Ada Example\n10:00 AM\nHello' }, meeting: 'meeting-1' },
    output: {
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
      preview: [{ author: 'Ada Example', at: '2026-12-14T10:00:00.000Z', text: 'Hello' }],
    },
  },
  'meetings.sync': {
    input: { slug: 'studio' },
    output: {
      receptionist: 'studio',
      read_at: '2026-12-14T08:00:00.000Z',
      complete: true,
      changed: 0,
      meetings: { held: 1 },
    },
  },
  'meetings.yours.send': {
    input: { slug: 'studio', id: 'a'.repeat(32) },
    output: { id: 'meeting-1', state: 'scheduled', changed: true },
  },
  'meetings.yours.unsend': {
    input: { slug: 'studio', id: 'meeting-1' },
    output: { id: 'meeting-1', state: 'cancelled', changed: true },
  },
  'meetings.yours.choose': {
    input: { slug: 'studio', show: ['team@example.com'] },
    output: { receptionist: 'studio', changed: true, shown: 1 },
  },
  'meetings.yours.notes': {
    input: { slug: 'studio', calendars: ['work@example.com'] },
    output: { receptionist: 'studio', changed: true, calendars: 1 },
  },
  'meetings.stance': {
    input: { slug: 'studio', id: 'meeting-1', stance: 'notes', answer_to_name: 'off' },
    output: {
      meeting: {
        id: 'meeting-1',
        stance: 'notes',
        stance_from: 'meeting',
        answer_to_name: false,
        answer_to_name_from: 'meeting',
      },
      changed: true,
    },
  },
  'meetings.test_call': {
    input: { slug: 'studio', start: '2026-12-29T10:00:00Z', tester: { name: 'Ada Example', email: 'ada@example.com' } },
    output: {
      brief: TEST_CALL_BRIEF,
      invitation: 'Test call with studio, about 15 minutes.',
      booking_state: 'pending',
    },
  },
  'meetings.test_call.result': {
    input: { slug: 'studio', call_id: 'call-0001' },
    output: { brief: TEST_CALL_BRIEF, for_tester: 'Test call with studio: not scored yet.' },
  },
  'meetings.test_call.correct': {
    input: { slug: 'studio', brief: 'tc_000000000001', item: 'human', mark: 'passed' },
    output: { brief: TEST_CALL_BRIEF, for_tester: 'Test call with studio: not scored yet.' },
  },
  'brief.refresh': { input: { slug: 'studio', id: 'bk_000000000001' }, output: { brief: 'Example' } },
  'meetings.panel.set': {
    input: { project_number: '123456789012' },
    output: { project_number: '123456789012', filed_as: 'meet-panel-deployment.json' },
  },
  'meetings.panel.withdraw': {
    input: { slug: 'studio', pass: 'panel_0123456789abcdef' },
    output: { pass: 'panel_0123456789abcdef', withdrawn: true },
  },
  'meetings.notes_to.set': { input: { to: 'off' }, output: { on: false, destination: null } },
  'brief.daily.send': { input: {}, output: { result: 'queued', day: '2027-01-10' } },
  'brief.daily.set': {
    input: { time: '07:30' },
    output: {
      settings: {
        on: false,
        destination: null,
        time: '07:30',
        zone: 'UTC',
        missed: 'late',
        empty: 'send',
        include_text: false,
      },
    },
  },
  'booking.approve': {
    input: { slug: 'studio', id: 'bk_000000000001' },
    output: {
      booking: {
        id: 'bk_000000000001',
        event_type_id: '101',
        slot_start: '2026-12-15T10:00:00.000Z',
        slot_end: null,
        state: 'booked',
        provider_booking_id: 'cal_bk_1',
        attendee_time_zone: 'UTC',
        created_at: '2026-12-14T10:00:00.000Z',
        updated_at: '2026-12-14T10:05:00.000Z',
        attendee_name: 'Alex Example',
        attendee_email: 'alex@example.com',
        title: null,
        guests: [],
        meeting_link: null,
        intake_call: false,
        meeting_url: null,
        origin: 'caller',
        invites_go_out: true,
        note: null,
        link_url: null,
        link_expires_at: null,
      },
      busy: null,
    },
  },
  'dm.configure': { input: { slug: 'studio', mode: 'connect' }, output: { enabled: true } },
  'drive.connect': { input: {}, output: { folders: [], left_out: 0, next: 'cardea drive files' } },
  'drive.disconnect': { input: {}, output: { revoked: true, next: 'Cardea no longer reads your Drive.' } },
  'dm.intake': {
    input: {
      slug: 'studio',
      source: 'reader',
      sender: 'example',
      name: 'Example',
      text: 'Hello',
      id: 'one',
      timestamp: 1,
      signature: 'a'.repeat(64),
    },
    output: { reply: LINKEDIN_DRAFT },
  },
  'linkedin.paste': {
    input: { slug: 'studio', profile: 'linkedin.com/in/example-person', name: 'Riley Example', text: 'Hello' },
    output: { name: 'Riley Example', reply: LINKEDIN_DRAFT },
  },
  'linkedin.mark_sent': {
    input: { slug: 'studio', id: LINKEDIN_DRAFT.id },
    output: { reply: { ...LINKEDIN_DRAFT, state: 'sent', sent_text: 'Hello', sent_at: '2026-12-14T10:05:00.000Z' } },
  },
  'replies.approve': {
    input: { slug: 'studio', id: 'rpl_000000000001' },
    output: {
      reply: {
        id: 'rpl_000000000001',
        session_id: 'sess-1',
        channel_id: 'channel.gmail',
        thread_id: 'thread-1',
        contact_id: 'contact-1',
        state: 'sent',
        draft_text: 'Hello',
        edited_text: null,
        sent_text: 'Hello',
        created_at: '2026-12-14T10:00:00.000Z',
        updated_at: '2026-12-14T10:05:00.000Z',
        expires_at: '2026-12-21T10:00:00.000Z',
        sent_at: '2026-12-14T10:05:00.000Z',
        dropped_at: null,
        drop_reason: null,
        review_state: null,
        review_request_id: null,
        review_outcome: null,
        review_note: null,
        review_at: null,
        stop_reason: null,
        send_unknown: false,
        kept_here: false,
      },
    },
  },
  'replies.edit': {
    input: { slug: 'studio', id: 'rpl_000000000001', text: 'Updated reply' },
    output: {
      reply: {
        id: 'rpl_000000000001',
        session_id: 'sess-1',
        channel_id: 'channel.gmail',
        thread_id: 'thread-1',
        contact_id: 'contact-1',
        state: 'held',
        draft_text: 'Hello',
        edited_text: 'Updated reply',
        sent_text: null,
        created_at: '2026-12-14T10:00:00.000Z',
        updated_at: '2026-12-14T10:05:00.000Z',
        expires_at: '2026-12-21T10:00:00.000Z',
        sent_at: null,
        dropped_at: null,
        drop_reason: null,
        review_state: null,
        review_request_id: null,
        review_outcome: null,
        review_note: null,
        review_at: null,
        stop_reason: null,
        send_unknown: false,
        kept_here: false,
      },
    },
  },
  'outgoing.settle': {
    input: { slug: 'studio', id: 'snd_000000000001', left: 'yes' },
    output: {
      send: {
        id: 'snd_000000000001',
        channel_id: 'channel.slack',
        purpose: 'reply',
        message: 'rpl_000000000001',
        at: '2026-12-14T10:00:00.000Z',
      },
      left: 'yes',
    },
  },
  'replies.drop': {
    input: { slug: 'studio', id: 'rpl_000000000001' },
    output: {
      reply: {
        id: 'rpl_000000000001',
        session_id: 'sess-1',
        channel_id: 'channel.gmail',
        thread_id: 'thread-1',
        contact_id: 'contact-1',
        state: 'dropped',
        draft_text: 'Hello',
        edited_text: null,
        sent_text: null,
        created_at: '2026-12-14T10:00:00.000Z',
        updated_at: '2026-12-14T10:05:00.000Z',
        expires_at: '2026-12-21T10:00:00.000Z',
        sent_at: null,
        dropped_at: '2026-12-14T10:05:00.000Z',
        drop_reason: 'operator_dropped',
        review_state: null,
        review_request_id: null,
        review_outcome: null,
        review_note: null,
        review_at: null,
        stop_reason: null,
        send_unknown: false,
        kept_here: false,
      },
    },
  },
  'booking.refuse': {
    input: { slug: 'studio', id: 'bk_000000000001' },
    output: {
      booking: {
        id: 'bk_000000000001',
        event_type_id: '101',
        slot_start: '2026-12-15T10:00:00.000Z',
        slot_end: null,
        state: 'refused',
        provider_booking_id: null,
        attendee_time_zone: 'UTC',
        created_at: '2026-12-14T10:00:00.000Z',
        updated_at: '2026-12-14T10:05:00.000Z',
        attendee_name: 'Alex Example',
        attendee_email: 'alex@example.com',
        title: null,
        guests: [],
        meeting_link: null,
        intake_call: false,
        meeting_url: null,
        origin: 'caller',
        invites_go_out: true,
        note: null,
        link_url: null,
        link_expires_at: null,
      },
    },
  },
  'booking.cancel': {
    input: { slug: 'studio', id: 'bk_000000000001' },
    output: {
      booking: {
        id: 'bk_000000000001',
        event_type_id: '101',
        slot_start: '2026-12-15T10:00:00.000Z',
        slot_end: null,
        state: 'cancelled',
        provider_booking_id: 'cal_bk_1',
        attendee_time_zone: 'UTC',
        created_at: '2026-12-14T10:00:00.000Z',
        updated_at: '2026-12-14T10:05:00.000Z',
        attendee_name: 'Alex Example',
        attendee_email: 'alex@example.com',
        title: null,
        guests: [],
        meeting_link: null,
        intake_call: false,
        meeting_url: null,
        origin: 'caller',
        invites_go_out: true,
        note: null,
        link_url: null,
        link_expires_at: null,
      },
    },
  },
  'booking.create': {
    input: {
      slug: 'studio',
      title: 'Planning',
      start: '2026-12-15T10:00:00Z',
      attendees: [{ name: 'Alex Example', email: 'alex@example.com' }],
    },
    output: {
      booking: {
        id: 'bk_000000000002',
        event_type_id: '101',
        slot_start: '2026-12-15T10:00:00Z',
        slot_end: null,
        state: 'requested',
        provider_booking_id: null,
        attendee_time_zone: 'UTC',
        created_at: '2026-12-14T10:00:00.000Z',
        updated_at: '2026-12-14T10:00:00.000Z',
        attendee_name: 'Alex Example',
        attendee_email: 'alex@example.com',
        note: null,
        title: 'Planning',
        guests: [],
        meeting_link: null,
        intake_call: false,
        meeting_url: null,
        origin: 'operator',
        invites_go_out: true,
        link_url: null,
        link_expires_at: null,
      },
      busy: null,
    },
  },
  'booking.reschedule': {
    input: { slug: 'studio', id: 'bk_000000000001', start: '2026-12-16T10:00:00Z' },
    output: {
      booking: {
        id: 'bk_000000000001',
        event_type_id: '101',
        slot_start: '2026-12-16T10:00:00Z',
        slot_end: null,
        state: 'booked',
        provider_booking_id: 'cal_bk_2',
        attendee_time_zone: 'UTC',
        created_at: '2026-12-14T10:00:00.000Z',
        updated_at: '2026-12-14T10:05:00.000Z',
        attendee_name: 'Alex Example',
        attendee_email: 'alex@example.com',
        note: null,
        title: null,
        guests: [],
        meeting_link: null,
        intake_call: false,
        meeting_url: null,
        origin: 'caller',
        invites_go_out: true,
        link_url: null,
        link_expires_at: null,
      },
      link: null,
      notice: null,
    },
  },
  'meetings.joiners.add': {
    input: { slug: 'studio', adapter: 'channel.test-meet' },
    output: {
      receptionist: 'studio',
      adapter: 'channel.test-meet',
      changed: true,
      revision: 2,
      next: 'cardea settings show studio',
    },
  },
  'meetings.joiners.remove': {
    input: { slug: 'studio', adapter: 'channel.test-meet' },
    output: {
      receptionist: 'studio',
      adapter: 'channel.test-meet',
      changed: true,
      revision: 2,
      next: 'cardea settings show studio',
    },
  },
  'knowledge.add': {
    input: { slug: 'studio', kind: 'faq', title: 'Opening hours', body: 'Weekdays, nine to five.' },
    output: { entry: KNOWLEDGE_ENTRY },
  },
  'knowledge.update': {
    input: { slug: 'studio', id: 'opening-hours', body: 'Weekdays, nine to five.' },
    output: { entry: KNOWLEDGE_ENTRY },
  },
  'knowledge.remove': {
    input: { slug: 'studio', id: 'opening-hours' },
    output: { id: 'opening-hours', removed: true },
  },
  'knowledge.draft': {
    input: { slug: 'studio', from: { name: 'about.md', text: 'We design signs.' } },
    output: {
      receptionist: 'studio',
      draft: '0123456789abcdef',
      source: 'about.md',
      created_at: '2026-01-01T00:00:00.000Z',
      left_out: 0,
      entries: [],
      next: 'cardea knowledge approve studio 0123456789abcdef',
    },
  },
  'knowledge.publish': {
    input: {
      review: { targets: ['studio'], facts: [{ topic: 'hours', title: 'Hours', text: 'Weekdays.' }], answering: false },
    },
    output: { added: 1 },
  },
  'knowledge.site.read': {
    input: { slug: 'studio', address: 'https://www.example.com' },
    output: {
      receptionist: 'studio',
      state: 'reading',
      reason: null,
      pages: 0,
      open: 0,
      next: 'cardea knowledge facts list studio',
    },
  },
  'knowledge.site.stop': { input: { slug: 'studio' }, output: { receptionist: 'studio', stopping: true } },
  'knowledge.facts.text': {
    input: { slug: 'studio', from: { text: 'Prices' } },
    output: {
      receptionist: 'studio',
      added: 1,
      left_out: 0,
      open: 1,
      kept: 0,
      list: null,
      next: 'cardea knowledge facts list studio',
    },
  },
  'knowledge.facts.talk': {
    input: { slug: 'studio', interview: 'gaps-ph-1' },
    output: {
      receptionist: 'studio',
      added: 1,
      left_out: 0,
      open: 1,
      kept: 0,
      list: null,
      next: 'cardea knowledge facts list studio',
    },
  },
  'knowledge.facts.add': {
    input: { slug: 'studio', title: 'Parking', body: 'Behind the shop.' },
    output: {
      receptionist: 'studio',
      added: 1,
      left_out: 0,
      open: 1,
      kept: 0,
      list: null,
      next: 'cardea knowledge facts list studio',
    },
  },
  'knowledge.facts.edit': {
    input: { slug: 'studio', id: 1, body: 'Behind the shop.' },
    output: {
      receptionist: 'studio',
      added: 1,
      left_out: 0,
      open: 1,
      kept: 0,
      list: null,
      next: 'cardea knowledge facts list studio',
    },
  },
  'knowledge.facts.choose': {
    input: { slug: 'studio', keep: [1] },
    output: {
      receptionist: 'studio',
      added: 1,
      left_out: 0,
      open: 1,
      kept: 0,
      list: null,
      next: 'cardea knowledge facts list studio',
    },
  },
  'knowledge.look.choose': {
    input: { slug: 'studio', keep: [1] },
    output: { receptionist: 'studio', kept: 1, next: 'cardea knowledge facts list studio' },
  },
  'knowledge.facts.share': {
    input: { slug: 'studio', list: '0123456789abcdef', answering: true },
    output: {
      receptionist: 'studio',
      shared: 1,
      rules: 0,
      receptionists: [{ slug: 'studio', answering: true }],
      next: 'cardea knowledge public studio',
    },
  },
  'knowledge.approve': {
    input: { slug: 'studio', draft: '0123456789abcdef' },
    output: {
      receptionist: 'studio',
      published: ['opening-hours'],
      unchanged: [],
      answering: false,
      next: 'cardea settings rules show studio',
    },
  },
  'knowledge.import': {
    input: { slug: 'studio', file: { name: 'faq.yaml', text: 'version: 1\nentries: []\n' }, dry_run: true },
    output: { file: 'faq.yaml', dry_run: true, added: [], updated: [], unchanged: [], removed: [], made_public: [] },
  },
  'contacts.add': {
    input: { slug: 'studio', name: 'Sam Example', email: 'sam@example.com' },
    output: { contact: CONTACT, created: true, adapter: 'memory.builtin' },
  },
  'contacts.card.set': {
    input: { slug: 'studio', phone: '+15550101', kind: 'other', name: 'note', value: 'prefers morning' },
    output: {
      receptionist: 'studio',
      contact_id: 'ct_000000000000000000000000',
      line: {
        id: 1,
        kind: 'other',
        name: 'note',
        value: 'prefers morning',
        by: 'operator',
        provenance: 'operator',
        at: '2026-03-01T10:00:00Z',
        calls: [],
        on: null,
        done: null,
        before: [],
      },
      created: true,
    },
  },
  'contacts.card.remove': {
    input: { slug: 'studio', phone: '+15550101', line: 1 },
    output: { receptionist: 'studio', contact_id: 'ct_000000000000000000000000', line: 1, removed: true },
  },
  'contacts.link': {
    input: { slug: 'studio', email: 'sam@example.com', rel: 'relates_to_operator', value: 'client' },
    output: { contact: CONTACT },
  },
  'memory.account.set': {
    input: { slug: 'studio', phone: '+15550101', key: 'plan', value: 'Pro' },
    output: { receptionist: 'studio', contact_id: 'ct_000000000000000000000000', key: 'plan' },
  },
  'memory.cards.build': {
    input: { slug: 'studio', dry_run: true },
    output: { receptionist: 'studio', dry_run: true, model_calls: 2, updated: 0, failed: 0 },
  },
  'memory.move': {
    input: { slug: 'studio', to: 'memory.mnemosyne' },
    output: {
      receptionist: 'studio',
      to: 'memory.mnemosyne',
      cards_found: 1,
      cards_copied: 1,
      conversations_found: 1,
      conversations_copied: 1,
      counts_match: true,
    },
  },
  'memory.account.import': {
    input: {
      slug: 'studio',
      file: { name: 'accounts.csv', text: 'phone,key,value\n+15550101,plan,Pro\n' },
      dry_run: true,
    },
    output: {
      file: 'accounts.csv',
      dry_run: true,
      written: { count: 1, rows: [1] },
      skipped: { count: 0, rows: [], reasons: {} },
    },
  },
  'character.import': {
    input: { slug: 'studio', default: true },
    output: {
      receptionist: 'studio',
      id: 'default',
      name: 'Doorway',
      adapter: 'default',
      source: 'default',
      credit: null,
      fallbacks: [],
      next: 'cardea character show studio',
    },
  },
  'policy.import': {
    input: {
      slug: 'studio',
      yaml: 'version: 1\ntime_zone: UTC\nbooking_tiers:\n  outsiders:\n    link: https://book.example.com/meet\n',
    },
    output: {
      receptionist: 'studio',
      imported_at: '2026-12-17T00:00:00.000Z',
      policy: {
        time_zone: 'UTC',
        segment_minutes: 60,
        hard_blocks: [],
        approval_only: [],
        tiers: [{ tier: 'outsiders', levels: [], link: 'https://book.example.com/meet', other_links: 0 }],
        evening_window: null,
        fallbacks: [],
        screener_call_min_lead_days: 7,
      },
      next: 'cardea policy show studio',
    },
  },
  'character.place': {
    input: { slug: 'studio', state: 'idle', image: 'a'.repeat(64) },
    output: { receptionist: 'studio', character: 'default', state: 'idle' },
  },
  'character.refresh': {
    input: { slug: 'studio' },
    output: { receptionist: 'studio', id: null, changed: ['voice'] },
  },
  'character.sample': {
    input: { slug: 'studio', voice: 'Puck', text: 'Hello.' },
    output: {
      receptionist: 'studio',
      provider: 'tts.google',
      model: 'gemini-3.8-flash-tts',
      voice: 'Puck',
      text: 'Hello.',
      trimmed: false,
      cached: true,
      format: 'wav',
      bytes: 48,
      file: 'sample.wav',
      audio: null,
      next: 'cardea settings wizard studio tts',
    },
  },
  'character.flayr.unlink': {
    input: {},
    output: { unlinked: true, revoked: true, next: 'cardea character flayr link' },
  },
  'character.remove': {
    input: { slug: 'studio' },
    output: { receptionist: 'studio', character: 'default', removed: true, next: 'cardea settings show studio' },
  },
  'desk.connection.configure': { input: { mode: 'disconnect' }, output: { connection: null } },
  'desk.intake': {
    input: {
      connection_id: `dc_${'0'.repeat(32)}`,
      source: 'linkedin',
      sender: 'linkedin.com/in/example-person',
      name: 'Example',
      text: 'Hello',
      id: 'one',
      timestamp: 1,
      signature: 'a'.repeat(64),
    },
    output: {
      item: {
        id: `di_${'0'.repeat(32)}`,
        connection_id: `dc_${'0'.repeat(32)}`,
        generation: 1,
        source: 'linkedin' as const,
        revision: 1,
        state: 'delivered' as const,
        rule: 'leads',
        destination: 'studio',
        category: 'lead' as const,
        class: 'lead' as const,
        verdict: 'clear' as const,
        sender_flags: [],
        hold_reason: null,
        reply_id: 'reply-1',
        answer: null,
        received_at: '2026-12-14T10:00:00.000Z',
        updated_at: '2026-12-14T10:00:00.000Z',
        screener: null,
        outcome: null,
        handoffs: 0,
        clarifications: 0,
        question_id: null,
        notice_id: null,
      },
      duplicate: false,
    },
  },
  'desk.paste': {
    input: { profile: 'linkedin.com/in/example-person', name: 'Riley Example', text: 'Hello' },
    output: {
      item: {
        id: `di_${'0'.repeat(32)}`,
        connection_id: `dc_${'0'.repeat(32)}`,
        generation: 1,
        source: 'linkedin' as const,
        revision: 1,
        state: 'delivered' as const,
        rule: 'leads',
        destination: 'studio',
        category: 'lead' as const,
        class: 'lead' as const,
        verdict: 'clear' as const,
        sender_flags: [],
        hold_reason: null,
        reply_id: 'reply-1',
        answer: null,
        received_at: '2026-12-14T10:00:00.000Z',
        updated_at: '2026-12-14T10:00:00.000Z',
        screener: null,
        outcome: null,
        handoffs: 0,
        clarifications: 0,
        question_id: null,
        notice_id: null,
      },
      duplicate: false,
    },
  },
  'desk.screen.resolve': {
    input: { id: `di_${'0'.repeat(32)}`, finding: 'unconfirmed' as const, reason: 'proof_missing' as const },
    output: {
      item: {
        id: `di_${'0'.repeat(32)}`,
        connection_id: `dc_${'0'.repeat(32)}`,
        generation: 1,
        source: 'linkedin' as const,
        revision: 1,
        state: 'held' as const,
        rule: 'scams',
        destination: null,
        category: 'scam' as const,
        class: 'lead' as const,
        verdict: 'suspect' as const,
        sender_flags: [],
        hold_reason: 'unsure',
        reply_id: null,
        answer: null,
        received_at: '2026-12-14T10:00:00.000Z',
        updated_at: '2026-12-14T10:00:00.000Z',
        screener: 'screen',
        outcome: 'unsure' as const,
        handoffs: 0,
        clarifications: 0,
        question_id: 'reply-1',
        notice_id: null,
      },
      events: [],
    },
  },
  'assistants.set': { input: { assistant: 'front', name: 'Ada' }, output: { slug: 'front', status: 'stored' } },
  'receptionist.answers_for': {
    input: { slug: 'studio', personal: true, name: 'Alex Example' },
    output: { receptionist: 'studio', answers_for: 'Personal: Alex Example', personal: true, changed: ['studio'] },
  },
  'receptionist.rename': {
    input: { slug: 'studio', name: 'Desk' },
    output: { slug: 'studio', name: 'Desk', named: true },
  },
  'assistants.face': {
    input: { assistant: 'front', face: 'picture' },
    output: {
      slug: 'front',
      face: 'picture',
      face_drawn: 'picture',
      faces: [
        { face: 'picture', available: true, reason: null },
        { face: '2d', available: false, reason: 'the face has no layered 2D art' },
        { face: '3d', available: false, reason: 'the face has no 3D model' },
      ],
    },
  },
  'assistants.remove': { input: { assistant: 'front' }, output: { slug: 'front', status: 'removed' } },
  'assistants.greetings.set': {
    input: { assistant: 'front', lines: [{ kind: 'hello', text: 'Hi, {name} here.' }] },
    output: { slug: 'front', status: 'stored' },
  },
  'assistants.greetings.suggest': {
    input: { assistant: 'front' },
    output: { assistant: 'front', ideas: [], left_out: 0, in_its_manner: false },
  },
  'roles.assign': {
    input: { role: 'studio', audience: 'outside', default_assistant: 'front' },
    output: {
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
    },
  },
  'numbers.assign': {
    input: { number: '+14155550100', receptionist: 'studio' },
    output: { number: '+14155550100', receptionist: 'studio', assistant: 'studio', allowed: ['studio'] },
  },
  'numbers.release': { input: { number: '+14155550100' }, output: { number: '+14155550100', note: 'ok' } },
  'numbers.fallback': {
    input: { number: '+14155550100', address: 'https://backup.example.test/answer' },
    output: { number: '+14155550100', fallback: 'https://backup.example.test/answer', note: 'ok' },
  },
  'numbers.name_lookup': {
    input: { number: '+14155550100', state: 'on' },
    output: { number: '+14155550100', name_lookup: true, note: 'ok' },
  },
  'numbers.assistant': {
    input: { slug: 'studio', assistant: 'front' },
    output: { receptionist: 'studio', assistant: 'front' },
  },
  'meetings.assistant': {
    input: { slug: 'studio', id: 'meeting-1', assistant: 'front' },
    output: { receptionist: 'studio', id: 'meeting-1', assistant: 'front' },
  },
  'meetings.research': {
    input: { slug: 'studio', id: 'meeting-1', in_calls: 'off' },
    output: { receptionist: 'studio', id: 'meeting-1', research: { in_calls: 'off' } },
  },
  'value.feedback.mark': {
    input: { slug: 'studio', item: 'booking', id: 'bk_000000000001', worth_it: 'yes' },
    output: {
      item: 'booking',
      id: 'bk_000000000001',
      worth_it: true,
      outcome: 'assistant',
      score: 55,
      kind: 'buy',
      marked_at: '2026-12-15T10:00:00.000Z',
      proposal: null,
      note: null,
    },
  },
  'value.policy.propose': {
    input: {
      base_revision: 0,
      policy: {
        bands: [
          { from: 70, outcome: 'operator' },
          { from: 0, outcome: 'assistant' },
        ],
      },
    },
    output: {
      status: 'pending',
      revision: 0,
      pending_approval: {
        id: 'apr_1',
        summary: 'Replace value policy revision 0.',
        expires_at: '2026-12-26T00:00:00.000Z',
      },
    },
  },
  'value.policy.apply': {
    input: {
      base_revision: 0,
      policy: {
        bands: [
          { from: 70, outcome: 'operator' },
          { from: 0, outcome: 'assistant' },
        ],
      },
    },
    output: { status: 'applied', revision: 1, pending_approval: null },
  },
  'value.suggestion.confirm': {
    input: { slug: 'studio', id: SUGGESTION_ID },
    output: suggestionAnswer('confirmed', 'assistant'),
  },
  'value.suggestion.change': {
    input: { slug: 'studio', id: SUGGESTION_ID, outcome: 'assistant', role: 'studio', assistant: 'ada' },
    output: suggestionAnswer('changed', 'assistant'),
  },
  'value.suggestion.drop': {
    input: { slug: 'studio', id: SUGGESTION_ID },
    output: suggestionAnswer('dropped', null),
  },
  'value.autonomy.set': {
    input: { slug: 'studio', kind: 'buy', level: 'suggest' },
    output: {
      kind: 'buy',
      from: 'assistant_calls',
      to: 'suggest',
      changed: true,
      next: 'cardea value autonomy studio',
    },
  },
  'share.set': { input: { on: false }, output: { on: false, changed: false, deleted: 0, next: 'cardea share list' } },
  'share.prepare': {
    input: { slug: 'studio' },
    output: { prepared: [], refused: 0, skipped: 0, spent_cents: 0, next: 'Nothing new to share yet.' },
  },
  'share.approve': {
    input: { id: SHARE_ID, hash: SHARE_HASH },
    output: { id: SHARE_ID, state: 'approved', hash: SHARE_HASH, next: `cardea share export ${SHARE_ID}` },
  },
  'share.edit': {
    input: { id: SHARE_ID, lesson: 1, text: 'Ask what the call is about first.' },
    output: {
      id: SHARE_ID,
      state: 'waiting',
      kinds: ['style_note'],
      hash: SHARE_HASH,
      file: 'format: cardea-lesson/1\n',
      next: `cardea share approve ${SHARE_ID}`,
    },
  },
  'share.drop': { input: { id: SHARE_ID }, output: { id: SHARE_ID, state: 'dropped', next: 'cardea share list' } },
  'share.export': {
    input: { id: SHARE_ID },
    output: {
      id: SHARE_ID,
      path: '/data/cardea/exports/lesson.yaml',
      file: 'format: cardea-lesson/1\n',
      hash: SHARE_HASH,
      links: [],
      next: 'Set the repository address first.',
    },
  },
  'share.repository': {
    input: { repository: 'example-org/lessons' },
    output: { repository: 'example-org/lessons', changed: true, next: 'cardea share export <id>' },
  },
  'desk.rules.set': {
    input: { base_revision: 0, proposal: { rules: [], default: 'studio' } },
    output: { status: 'applied', revision: 1, pending_approval: null },
  },
  'operator_address.set': { input: { provider: 'none' }, output: { provider: 'none', url: null, lines: [] } },
  'where.service.install': {
    input: { kind: 'systemd' },
    output: {
      service: { kind: 'systemd', installed: true, enabled: true, active: true, starts_at_boot: true },
      lines: [],
      next: 'cardea status',
    },
  },
  'where.service.remove': {
    input: {},
    output: { removed: true, lines: [] },
  },
  'host.rent': {
    input: { slug: 'studio', monthlyUsd: '10.00', address: 'calls.example.org' },
    output: { order: 1, installed: false, lines: [] },
  },
  'host.release': {
    input: { service: 'vps-test.vps.ovh.us' },
    output: { termination: 'requested', next: 'Check email.' },
  },
  'where.move': {
    input: { slug: 'studio', host: 'server.example.org' },
    output: {
      receptionist: 'studio',
      host: 'server.example.org',
      runtime: 'node',
      service: { kind: 'systemd', installed: true, enabled: true, active: true, starts_at_boot: true },
      answering: true,
      operator_address: 'http://127.0.0.1:8752 on server.example.org',
      reach: 'ssh -N -L 18752:127.0.0.1:8752 server.example.org',
      secrets_to_enter: [],
      lines: [],
    },
  },
  'where.receive': {
    input: { from: 'incoming/studio' },
    output: { receptionist: 'studio', created: [], required_secrets: [], next: 'cardea doctor' },
  },
  'where.pack': {
    input: { to: 'backups' },
    output: { folder: 'backups/cardea-install', receptionists: [], left: [], keys: [], moved: true, lines: [] },
  },
  'where.unpack': {
    input: { from: 'backups/cardea-install' },
    output: { receptionists: ['studio'], keys: [], answers: true, set_aside: null, lines: [] },
  },
  'where.answer': { input: {}, output: { changed: true, lines: [] } },
  'public_address.set': { input: { address: 'calls.example.org' }, output: PUBLIC_ADDRESS },
  'public_address.fixed': { input: {}, output: PUBLIC_ADDRESS },
  'public_address.check': { input: {}, output: PUBLIC_ADDRESS },
  'update.apply': { input: {}, output: { outcome: 'current', from: '1.0.0', lines: [] } },
  'update.mode': {
    input: { mode: 'notify' },
    output: { mode: 'off', source: 'github:mdostal/cardea', meetingWindowMinutes: 60, tokenStored: false },
  },
  'update.window': {
    input: { minutes: 90 },
    output: { mode: 'off', source: 'github:mdostal/cardea', meetingWindowMinutes: 60, tokenStored: false },
  },
  'update.source': {
    input: { source: 'folder:/var/lib/cardea-releases' },
    output: { mode: 'off', source: 'github:mdostal/cardea', meetingWindowMinutes: 60, tokenStored: false },
  },
  'update.send': {
    input: { host: 'server.example.org' },
    output: { outcome: 'already_there', host: 'server.example.org', version: '1.1.0', lines: [] },
  },
  'screen.note.add': {
    input: { slug: 'studio', id: 'meeting-1', text: 'Ask about the dates' },
    output: {
      note: {
        id: 'note_1',
        text: 'Ask about the dates',
        pinned: false,
        created_at: '2026-12-24T10:00:00.000Z',
        edited_at: null,
      },
      live: false,
    },
  },
  'screen.note.edit': {
    input: { slug: 'studio', id: 'meeting-1', note: 'note_1', text: 'Ask about the dates' },
    output: {
      note: {
        id: 'note_1',
        text: 'Ask about the dates',
        pinned: false,
        created_at: '2026-12-24T10:00:00.000Z',
        edited_at: null,
      },
      live: false,
    },
  },
  'screen.note.pin': {
    input: { slug: 'studio', id: 'meeting-1', note: 'note_1' },
    output: {
      note: {
        id: 'note_1',
        text: 'Ask about the dates',
        pinned: false,
        created_at: '2026-12-24T10:00:00.000Z',
        edited_at: null,
      },
      live: false,
    },
  },
  'screen.note.delete': {
    input: { slug: 'studio', id: 'meeting-1', note: 'note_1' },
    output: { id: 'note_1', deleted: true, live: false },
  },
  'screen.lookup': {
    input: { slug: 'studio', id: 'meeting-1', host: 'acme.example' },
    output: {
      lookup: {
        id: 'l1-1',
        state: 'refused',
        reason: 'not_in_call',
        candidate: null,
        host: 'acme.example',
        description: null,
        at: '2026-12-24T10:00:00.000Z',
      },
    },
  },
  'screen.ask': {
    input: { slug: 'studio', id: 'meeting-1', question: 'timeline?' },
    output: { ask_id: 'a1', state: 'thinking', answer: null, lines: [], entries: [] },
  },
  'update.migrate': { input: {}, output: { migrated: [], failed: [] } },
  'update.auto': { input: {}, output: { mode: 'off', lines: [] } },
};

describe('control/audit-via (B6b.10)', () => {
  it('finds mutating operations in the registry', () => {
    expect(MUTATING_OPS.length).toBeGreaterThan(0);
  });

  for (const op of MUTATING_OPS) {
    it(`audits each enabled surface for ${op.name}`, async () => {
      const fixture = FIXTURES[op.name];
      expect(fixture, `missing fixture for mutating op ${op.name}`).toBeDefined();

      const home = makeHome();
      const sys = await openSystemStore(home);
      await sys.close();

      // Build a single-op registry with a stub handler and no approval gate so we test the audit path directly.
      const stubOp: AnyOperation = {
        ...op,
        class: undefined,
        approvalRequiredWhen: undefined,
        confirm: undefined,
        handler: async () => fixture?.output,
      };
      const reg = createOperationRegistry([stubOp]);
      const services = {} as OperationServices;

      // 1. CLI
      if (op.surfaces.cli) {
        const ctx = createOperationContext({ home, via: 'cli', actor: 'operator', services });
        await reg.invoke(ctx, op.name, fixture?.input, { confirmed: true });
      }

      // 2. API
      if (op.surfaces.api) {
        const app = createOperatorServer({
          version: 'test',
          host: '127.0.0.1',
          port: 0,
          logger: captureLogger().log,
          api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
          control: createApiPlugin(reg, { home, services }),
        });
        await app.ready();
        const res = await app.inject({
          method: 'POST',
          url: `/api/v1/operations/${op.name}`,
          headers: bearer(TOKEN),
          payload: fixture?.input,
        });
        expect(res.statusCode, `API ${op.name}`).toBe(200);
        await app.close();
      }

      // 3. MCP
      if (op.surfaces.mcp) {
        const mcp = createMcpServer(reg, { home, services }, { scope: 'full' });
        const res = await mcp.callTool(op.name, fixture?.input, { clientName: 'test-mcp-client' });
        expect(res.isError, `MCP ${op.name}`).toBeFalsy();
        await mcp.close();
      }

      // Verify one `operation_executed` row per enabled surface with the exact `via` value.
      const db = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
      const rows = await db.all<{
        kind: string;
        operation: string;
        via: string;
        client: string | null;
        token_id: string | null;
      }>(
        "select kind, operation, via, client, token_id from system_audit where kind = 'operation_executed' and operation = ?",
        [op.name],
      );
      await db.close();

      const expectedVias = [
        ...(op.surfaces.cli ? ['cli'] : []),
        ...(op.surfaces.api ? ['api'] : []),
        ...(op.surfaces.mcp ? ['mcp'] : []),
      ];
      expect(
        rows.map((r) => r.via),
        `${op.name} audited vias`,
      ).toEqual(expectedVias);
    });
  }

  it('copies requesting_surface into via for approval requests', async () => {
    const home = makeHome();
    const sys = await openSystemStore(home);
    await sys.close();
    const db = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
    onCleanup(() => db.close());
    const approvals = createApprovalStore(db);
    await approvals.request({
      operation: 'settings.set',
      receptionistSlug: 'studio',
      input: { slug: 'studio', key: 'response_rules.may_respond', value: 'true' },
      summary: 'Enable responding',
      surface: 'mcp',
    });
    const approvalRow = await db.get<{ kind: string; requesting_surface: string; via: string }>(
      "select kind, requesting_surface, via from system_audit where kind = 'approval_requested'",
    );
    expect(approvalRow).toEqual({
      kind: 'approval_requested',
      requesting_surface: 'mcp',
      via: 'mcp',
    });
  });
});
