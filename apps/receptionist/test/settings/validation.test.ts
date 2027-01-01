import { describe, expect, it } from 'vitest';
import { settingsDocument } from '../../src/settings/schema.js';
import { slug } from '../store/fixtures.js';
import { CLI, settingsHome, snapshot } from './helpers.js';

const YES: typeof CLI = { ...CLI, confirmedVia: 'yes-flag' };

describe('R0.15 settings: validation (B5.2)', () => {
  it('an unknown key fails naming the problem and nothing changes', async () => {
    const h = await settingsHome();
    const before = await snapshot(h);

    const unknown = await h.run(['settings', 'set', 'studio', 'colour', 'blue']);
    expect(unknown.code).toBe(1);
    expect(unknown.err).toBe(
      'error: colour is not a setting that can be set; choose one of: type, level, response_rules.may_respond, ' +
        'recording.audio_default, recording.per_call_override, recording.announce, recording.wording, ' +
        'retention.transcripts_days, retention.contacts_days, retention.recordings_days, ' +
        'retention.card_follows_transcripts, safety.rules_version, ' +
        'safety.operator_segments.add, safety.operator_segments.remove, notices.include_summary, notices.include_brief, contacts_sink.auto_send, replies.hold, human_review.reply, human_review.new_message, replies.expire_days, identity.self_pairing, push.approval, push.handover, push.booking, push.message, push.notes, push.cover, push.request, push.companion, push.missed, handover.ring, handover.wait_seconds, handover.through, handover.ring_seconds, handover.unanswered, knowledge.levels, knowledge.elevation.passphrase, knowledge.elevation.internal_call, ' +
        'memory.mention_first, memory.recall_max_chars, memory.last_call_max_chars, memory.recall_wait_ms, ' +
        'talk.model, brain.mode, brain.model, brain.timeout_ms, brain.max_thoughts, research.in_calls, research.depth, research.drive, screen.spend_cents, screen.ask_after_stop, screen.lookup.auto, improve.auto.examples, improve.auto.offer_wording, ' +
        'improve.auto.question_order, improve.auto.knowledge_drafts, improve.auto.style_notes, improve.bar, ' +
        'improve.budget_cents, judge.model, ' +
        'text.idle_minutes, ' +
        'text.messages_per_minute, text.sessions_per_contact_day, text.sessions_per_day, calls.opening_line, calls.person_answer, meetings.auto_join, ' +
        'meetings.trusted_organisers.add, meetings.trusted_organisers.remove, meetings.select, ' +
        'meetings.invite_address, meetings.operator_address, meetings.order, meetings.orders.google_meet, meetings.orders.zoom, meetings.orders.teams, meetings.orders.webex, meetings.notes_services, meetings.record_audio, meetings.hearing, meetings.listen, meetings.tools, meetings.stance, meetings.answer_to_name, meetings.with_operator, ' +
        'meetings.opening_line, meetings.display_name, meetings.ai_clients_may_join, meetings.say_title, ' +
        'meetings.when_not_ready, meetings.few_entries_ok, meetings.greet_arrivals, meetings.wait_for_people, meetings.room_picture, ' +
        'meetings.networking.intro_text, meetings.networking.intro_links.add, meetings.networking.intro_links.remove, ' +
        'meetings.networking.intro_post, meetings.networking.chat_invites, meetings.cover.mode, ' +
        'meetings.cover.after_minutes, meetings.cover.operator_names, meetings.cover.operator_spoken_name, ' +
        'meetings.companion.announcement, meetings.companion.not_person_line, meetings.companion.room_voice, ' +
        'meetings.companion.ask_about, meetings.companion.sit_in, meetings.companion.private_note, ' +
        'meetings.companion.notes_per_call, meetings.companion.note_gap_seconds, meetings.companion.spend_cents, ' +
        'meetings.companion.room_lines_per_call, meetings.companion.room_line_gap_minutes, ' +
        'meetings.companion.room_pause_seconds, meetings.companion.capture_feed, meetings.companion.phone_calls, ' +
        'meetings.companion.role_max_notes, meetings.companion.role_gap_seconds, meetings.companion.role_spend_cents, ' +
        'meetings.dial_in.allowed, meetings.dial_in.notes, meetings.dial_in.allowed_countries, meetings.dial_in.settle_seconds, meetings.sync_minutes, ' +
        'meetings.join_before_seconds, meetings.late_join_minutes, meetings.admit_wait_seconds, ' +
        'meetings.operator_wait_seconds, meetings.max_minutes, meetings.max_joins_per_day, meetings.max_concurrent_meetings, meetings.keep_days, meetings.deaf_notice_seconds, meetings.rejoin_seconds, meetings.guest_wait_minutes, meetings.guest_alert_minutes, ' +
        'booking.mode, booking.event_type, booking.days_ahead, booking.daily_limit, booking.notice_hours, booking.time_zone, booking.hold_in_meetings, booking.meet_link, booking.create_mode, booking.reschedule_mode, ' +
        'sellers.signs.add, sellers.signs.remove, sellers.standing_offer, sellers.keep_limit, sellers.handling, ' +
        'house_rules.prices_from_knowledge, house_rules.ask_one_pager, house_rules.one_pager_auto_send, ' +
        'house_rules.partner_direction, house_rules.always_through.add, house_rules.always_through.remove, ' +
        'house_rules.never_through.add, house_rules.never_through.remove, house_rules.urgent_signs.add, ' +
        'house_rules.urgent_signs.remove, house_rules.urgent_hours, house_rules.questions_first_project, house_rules.questions_first_job, house_rules.questions_first_partner, house_rules.questions_first_other, house_rules.delivery, house_rules.delivery_score, ' +
        'speech.early_answer, speech.pronunciations.set, speech.pronunciations.remove, room_sound.choice, room_sound.kinds, room_sound.level_dbfs, room_sound.own, chattiness, ' +
        'persona.offers.add, persona.offers.remove, persona.fillers, persona.examples.add, persona.examples.remove, ' +
        'persona.department, persona.purpose, persona.referral.we_pay, persona.referral.they_pay, persona.playbook, persona.audience, ' +
        'context_asks.opening, context_asks.compensation, context_asks.scope, context_asks.role, context_asks.general, ' +
        'context_asks.async_video, context_asks.screener_call, context_asks.closing\n',
    );
    // The rules hash is shown, never set, and a key that is not shaped like one is not echoed.
    expect((await h.run(['settings', 'set', 'studio', 'safety.rules_hash', '0'])).err).toMatch(
      /^error: safety\.rules_hash is not a setting that can be set/,
    );
    const odd = await h.run(['settings', 'set', 'studio', 'Not A Key 0000', 'x']);
    expect(odd.err).toMatch(/^error: that is not a setting that can be set/);
    expect(odd.err).not.toContain('0000');
    expect((await h.run(['settings', 'set', 'nobody', 'level', 'basic'])).err).toMatch(
      /^error: no receptionist nobody/,
    );

    expect(await snapshot(h)).toEqual(before);
  });

  it('an adapter not in that capability fails naming the problem and nothing changes', async () => {
    const h = await settingsHome();
    const before = await snapshot(h);
    const adapter = (...args: string[]) => h.run(['settings', 'adapter', 'studio', ...args, '--yes']);

    // Registered, but for another capability.
    const wrong = await adapter('llm', 'memory.other');
    expect(wrong.code).toBe(1);
    expect(wrong.err).toBe('error: memory.other is not a llm adapter; run cardea adapters list\n');
    // Not registered at all.
    expect((await adapter('memory', 'memory.gone')).err).toBe(
      'error: memory.gone is not a memory adapter; run cardea adapters list\n',
    );
    // Not a capability, and not an adapter id.
    expect((await adapter('telepathy', 'memory.other')).err).toMatch(
      /^error: that is not a capability; choose one of: /,
    );
    expect((await adapter('memory', 'Memory Other')).err).toMatch(/^error: <adapter>: an adapter id looks like/);
    // The secrets adapter is fixed: no setting changes it (B4.16).
    expect((await adapter('secrets', 'secrets.local')).err).toBe(
      'error: secrets is always secrets.local; no setting changes it\n',
    );
    expect((await adapter('secrets', 'none')).code).toBe(1);

    expect(await snapshot(h)).toEqual(before);
  });

  it('settings the schema rejects fail naming the problem and nothing changes', async () => {
    const h = await settingsHome();
    const before = await snapshot(h);

    // A value the settings schema does not allow: the allowed values are named, the value is not echoed.
    const level = await h.run(['settings', 'set', 'studio', 'level', 'nonsense-0000']);
    expect(level.code).toBe(1);
    expect(level.err).toBe('error: level must be basic or responding\n');
    expect((await h.run(['settings', 'set', 'studio', 'type', 'nonsense'])).err).toBe(
      'error: type must be incoming-calls, full, internal-call-centre, cautious-screener\n',
    );
    expect((await h.run(['settings', 'set', 'studio', 'response_rules.may_respond', 'maybe'])).err).toBe(
      'error: response_rules.may_respond must be true or false\n',
    );

    // Adapter settings the adapter's own schema rejects: the fields are named, no value is.
    const missing = await h.run(['settings', 'adapter', 'studio', 'llm', 'llm.openai', '--yes']);
    expect(missing.err).toMatch(/^error: llm\.openai does not accept these settings; missing or not valid: model\./);
    const extra = await h.service.setAdapter(
      h.home,
      { slug: slug('studio'), capability: 'memory', adapter: 'memory.other', settings: { surprise: 'value-0000' } },
      YES,
    );
    expect(extra).toEqual({
      ok: false,
      reason: expect.stringMatching(/^memory\.other does not accept these settings; missing or not valid: /),
    });
    expect(JSON.stringify(extra)).not.toContain('value-0000');

    expect(await snapshot(h)).toEqual(before);

    // Answer rules the document schema rejects: the key is named, the phrase is not.
    await h.service.setSetting(
      h.home,
      { slug: slug('studio'), key: 'type', value: 'full' },
      { ...CLI, confirmedVia: 'prompt' },
    );
    const beforeRules = await snapshot(h);
    const rules = await h.service.setAnswerRules(
      h.home,
      { slug: slug('studio'), change: { never_say: ['x0'] } },
      { ...CLI, confirmedVia: 'prompt' },
    );
    expect(rules).toEqual({ ok: false, reason: expect.stringContaining('response_rules.answers.never_say') });
    expect(JSON.stringify(rules)).not.toContain('x0');
    expect(await snapshot(h)).toEqual(beforeRules);

    // The schema is closed: an unknown top-level key or block key is rejected.
    const { document } = await h.stored('studio');
    expect(settingsDocument.safeParse(document).success).toBe(true);
    expect(settingsDocument.safeParse({ ...(document as object), extra: 1 }).success).toBe(false);
    expect(settingsDocument.safeParse({ ...(document as object), level: 'full' }).success).toBe(false);
  });
});
