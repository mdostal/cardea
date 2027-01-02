import { composeRules, FIXED_RULES } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ADAPTERS } from '../../src/adapters/index.js';
import { CAPABILITY_IDS } from '../../src/capabilities.js';
import { createAdapterMechanism } from '../../src/core/main.js';
import { readOperatorToken } from '../../src/home/token.js';
import { machineTimeZone } from '../../src/meetings/chat/time.js';
import { WITH_OPERATOR_DEFAULT } from '../../src/settings/schema.js';
import { createSettingsServices } from '../../src/settings/service.js';
import { slug } from '../store/fixtures.js';
import { envName, readSecretsEnv, writeSecretsEnv } from '../support/adapter-home.js';
import { CLI, memoryAdapter, settingsHome } from './helpers.js';

describe('R0.15 settings: show (B5.8)', () => {
  it('prints no secret', async () => {
    const h = await settingsHome();
    const shown = await h.run(['settings', 'show', 'studio']);
    expect(shown.code).toBe(0);
    // Every setting, then the adapter of every capability.
    expect(shown.out).toBe(
      [
        'receptionist: studio',
        'revision: 1',
        'setting                                   value',
        'settings_version                          1',
        'type                                      incoming-calls',
        'level                                     basic',
        'response_rules.version                    1',
        'response_rules.may_respond                false',
        'recording.audio_default                   not chosen',
        'recording.per_call_override               true',
        'recording.announce                        true',
        'recording.wording                         long',
        'retention.transcripts_days                keep',
        'retention.contacts_days                   keep',
        'retention.recordings_days                 keep',
        'retention.card_follows_transcripts        false',
        'safety.rules_version                      1',
        `safety.rules_hash                         ${composeRules(FIXED_RULES, []).hash}`,
        'safety.operator_segments                  none',
        'notices.include_summary                   false',
        'notices.include_brief                     false',
        'identity.self_pairing                     false',
        'contacts_sink.auto_send                   false',
        'push.approval                             true',
        'push.handover                             true',
        'push.booking                              true',
        'push.message                              true',
        'push.notes                                true',
        'push.cover                                true',
        'push.request                              true',
        'push.companion                            true',
        'push.missed                               true',
        'handover.ring                             phone',
        'handover.wait_seconds                     20',
        'handover.through                          fit',
        'handover.ring_seconds                     25',
        'handover.unanswered                       message',
        'knowledge.levels                          owner default',
        'knowledge.elevation.passphrase            false',
        'knowledge.elevation.internal_call         false',
        'memory.mention_first                      false',
        'memory.recall_max_chars                   6000',
        'memory.last_call_max_chars                2000',
        'memory.recall_wait_ms                     150',
        'talk.model                                none',
        'brain.mode                                default',
        'brain.model                               default',
        'brain.timeout_ms                          20000',
        'brain.max_thoughts                        4',
        'judge.model                               off',
        'research.in_calls                         when_hosting',
        'research.depth                            basic',
        'research.drive                            false',
        'screen.spend_cents                        40',
        'screen.ask_after_stop                     true',
        'screen.lookup.auto                        false',
        'improve.auto.examples                     ask',
        'improve.auto.offer_wording                ask',
        'improve.auto.question_order               ask',
        'improve.auto.knowledge_drafts             ask',
        'improve.auto.style_notes                  ask',
        'improve.bar                               70',
        'improve.budget_cents                      50',
        'improve.question_order                    none',
        'improve.knowledge_drafts                  0',
        'improve.style_notes                       none',
        'text.idle_minutes                         30',
        'text.messages_per_minute                  20',
        'text.sessions_per_contact_day             10',
        'text.sessions_per_day                     200',
        'calls.opening_line                        default',
        'calls.person_answer                       default',
        'meetings.auto_join                        anyone',
        'meetings.trusted_organisers               none',
        'meetings.select                           attendee',
        'meetings.invite_address                   none',
        'meetings.operator_address                 none',
        'meetings.joiners                          none',
        'meetings.your_calendars                   none',
        'meetings.notes_calendars                  none',
        'meetings.order                            dial_in, browser, hosted',
        'meetings.orders.google_meet               browser, dial_in, hosted, afterwards',
        'meetings.orders.zoom                      dial_in, hosted, this_computer, afterwards',
        'meetings.orders.teams                     dial_in, browser, hosted, this_computer, afterwards',
        'meetings.orders.webex                     dial_in, hosted, this_computer',
        'meetings.notes_services                   not chosen',
        'meetings.record_audio                     not chosen',
        'meetings.hearing                          captions',
        'meetings.listen                           conversation',
        'meetings.tools                            default',
        'meetings.stance                           auto',
        'meetings.answer_to_name                   true',
        `meetings.with_operator                    ${WITH_OPERATOR_DEFAULT}`,
        'meetings.dial_in.allowed                  not chosen',
        'meetings.dial_in.notes                    false',
        'meetings.dial_in.allowed_countries        own',
        'meetings.dial_in.settle_seconds           8',
        'meetings.sync_minutes                     5',
        'meetings.join_before_seconds              30',
        'meetings.late_join_minutes                10',
        'meetings.admit_wait_seconds               300',
        'meetings.operator_wait_seconds            120',
        'meetings.max_minutes                      60',
        'meetings.max_joins_per_day                8',
        'meetings.max_concurrent_meetings          1',
        'meetings.keep_days                        keep',
        'meetings.deaf_notice_seconds              90',
        'meetings.rejoin_seconds                   30',
        'meetings.guest_wait_minutes               booked_end',
        'meetings.guest_alert_minutes              5',
        'meetings.opening_line                     default',
        'meetings.display_name                     default',
        'meetings.ai_clients_may_join              true',
        'meetings.say_title                        true',
        'meetings.when_not_ready                   join',
        'meetings.few_entries_ok                   false',
        'meetings.greet_arrivals                   true',
        'meetings.wait_for_people                  true',
        'meetings.room_picture                     off',
        'meetings.networking.intro_text            none',
        'meetings.networking.intro_links           none',
        'meetings.networking.intro_post            ask',
        'meetings.networking.chat_invites          false',
        'meetings.cover.mode                       notes',
        'meetings.cover.after_minutes              5',
        'meetings.cover.operator_names             none',
        'meetings.cover.operator_spoken_name       none',
        'meetings.companion.announcement           default',
        'meetings.companion.not_person_line        default',
        'meetings.companion.room_voice             off',
        'meetings.companion.ask_about              own_line',
        'meetings.companion.sit_in                 switched_on',
        'meetings.companion.private_note           full_note',
        'meetings.companion.notes_per_call         5',
        'meetings.companion.note_gap_seconds       90',
        'meetings.companion.spend_cents            25',
        'meetings.companion.room_lines_per_call    2',
        'meetings.companion.room_line_gap_minutes  5',
        'meetings.companion.room_pause_seconds     2',
        'meetings.companion.capture_feed           false',
        'meetings.companion.phone_calls            false',
        'meetings.companion.role_max_notes         default',
        'meetings.companion.role_gap_seconds       default',
        'meetings.companion.role_spend_cents       default',
        'booking.mode                              hold',
        'booking.event_type                        none',
        'booking.days_ahead                        14',
        'booking.daily_limit                       10',
        'booking.notice_hours                      4',
        // PANT-3418: with none given, the time zone of this machine.
        `booking.time_zone                         ${machineTimeZone()}`,
        'booking.hold_in_meetings                  true',
        'booking.meet_link                         true',
        'booking.create_mode                       hold',
        'booking.reschedule_mode                   hold',
        'sellers.signs                             Vague about who they are, or changes when asked; Could be sent to anyone; names nothing specific to this operator; Answers a direct question with another offer; Asks for money, a login, a file, or another app',
        'sellers.standing_offer                    none',
        'sellers.keep_limit                        6',
        'sellers.handling                          hear_out',
        'house_rules.prices_from_knowledge         true',
        'house_rules.ask_one_pager                 true',
        'house_rules.one_pager_auto_send           false',
        'house_rules.partner_direction             true',
        'house_rules.always_through                none',
        'house_rules.never_through                 none',
        'house_rules.urgent_signs                  It is urgent or an emergency; Something is down or broken right now; A deadline is today',
        'house_rules.urgent_hours                  08:00-20:00',
        'house_rules.questions_first_project       2',
        'house_rules.questions_first_job           0',
        'house_rules.questions_first_partner       0',
        'house_rules.questions_first_other         0',
        'house_rules.delivery                      now',
        'house_rules.delivery_score                70',
        'speech.early_answer                       false',
        'speech.pronunciations                     none',
        'room_sound.choice                         none',
        'room_sound.kinds                          fan,home,office,coffee_shop',
        'room_sound.level_dbfs                     -46',
        'room_sound.own                            any',
        'chattiness                                normal',
        'persona.offers                            default (built from what is on)',
        'persona.fillers                           true',
        'persona.examples                          none',
        'persona.department                        none',
        'persona.purpose                           none',
        'persona.referral.we_pay                   none',
        'persona.referral.they_pay                 none',
        'persona.playbook                          none',
        'persona.audience                          none',
        'context_asks.opening                      none',
        'context_asks.compensation                 none',
        'context_asks.scope                        none',
        'context_asks.role                         none',
        'context_asks.general                      none',
        'context_asks.async_video                  none',
        'context_asks.screener_call                none',
        'context_asks.closing                      none',
        'character.name                            none',
        'capability          adapter         settings',
        'secrets             secrets.local   fixed',
        'memory              memory.builtin  -',
        'llm                 -               -',
        'stt                 -               -',
        'tts                 -               -',
        'channel             -               -',
        'numbers             -               -',
        'voice_runtime       -               -',
        'calendar            -               -',
        'booking             -               -',
        'email               -               -',
        'translation         -               -',
        'room_sound          -               -',
        'embeddings          -               -',
        'notes_source        -               -',
        'meeting_transcript  -               -',
        'storage             -               -',
        'character           -               -',
        'outreach_check      -               -',
        'contacts_sink       -               -',
        'crm                 -               -',
        'contact_check       -               -',
        'lookup              -               -',
        'phone_agent         -               -',
        'send_approvals      -               -',
        'host                -               -',
        '',
      ].join('\n'),
    );

    const json = JSON.parse((await h.run(['settings', 'show', 'studio', '--json'])).out) as {
      settings: { setting: string }[];
      adapters: { capability: string; adapter: string | null }[];
    };
    expect(json.adapters.map((entry) => entry.capability)).toEqual([...CAPABILITY_IDS]);
    expect(json.adapters.filter((entry) => entry.adapter !== null).map((entry) => entry.adapter)).toEqual([
      'secrets.local',
      'memory.builtin',
    ]);

    // Secrets of this home: the operator token, a secret of the receptionist's llm adapter, and a
    // credential someone put into an adapter's settings by mistake.
    const operatorToken = readOperatorToken(h.home).reveal();
    const llmKey = 'placeholder-llm-value-0001';
    const mistaken = 'placeholder-mistaken-value-0002';
    writeSecretsEnv(h.home, { 'studio/llm.openai/API_KEY': llmKey }, readSecretsEnv(h.home));
    expect(readSecretsEnv(h.home)).toContain(`${envName('studio/llm.openai/API_KEY')}=${llmKey}`);
    const withCredentialField = {
      ...memoryAdapter('memory.keyed'),
      settingsSchema: z.strictObject({ region: z.string(), access_token: z.string() }),
    };
    const mechanism = createAdapterMechanism({ env: {}, adapters: [...ADAPTERS, withCredentialField] });
    const service = createSettingsServices({ registry: mechanism.registry });
    expect(
      await service.setAdapter(
        h.home,
        { slug: slug('studio'), capability: 'host', adapter: 'host.ovh-us', settings: {} },
        CLI,
      ),
    ).toMatchObject({ ok: false, reason: expect.stringContaining('install') });
    const set = await service.setAdapter(
      h.home,
      {
        slug: slug('studio'),
        capability: 'memory',
        adapter: 'memory.keyed',
        settings: { region: 'eu', access_token: mistaken },
      },
      { ...CLI, confirmedVia: 'yes-flag' },
    );
    expect(set).toMatchObject({ ok: true, changed: true });
    await h.run(['settings', 'adapter', 'studio', 'llm', 'llm.openai', '--yes']);

    for (const args of [
      ['settings', 'show', 'studio'],
      ['settings', 'show', 'studio', '--json'],
    ]) {
      const printed = await h.run(args);
      expect(printed.code).toBe(0);
      expect(printed.out).toContain('memory.keyed');
      expect(printed.out).toContain('region=eu, access_token=[redacted]');
      for (const secret of [operatorToken, llmKey, mistaken]) {
        expect(printed.out + printed.err).not.toContain(secret);
      }
    }
  });
});
