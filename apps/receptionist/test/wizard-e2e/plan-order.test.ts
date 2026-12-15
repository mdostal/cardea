// S1.124: the wizard's plan, built over this build's own adapters, asks in the operator's order:
// identity, the model, screening, the forward target, recording, how people reach it, browser voice,
// the voice runtime, the carrier account, the number, the public address, then review, apply and verify. A
// path that was not chosen adds no step, and the plan is plain data.
import { describe, expect, it } from 'vitest';
import { createAdapterMechanism } from '../../src/core/main.js';
import { buildWizardPlan } from '../../src/wizard/plan.js';
import { presetOf } from '../../src/wizard/steps/core.js';

const registry = createAdapterMechanism({ env: {} }).registry;

const BASE = {
  slug: 'studio',
  brand: 'Example Studio',
  blurb: 'Design consulting.',
  type: 'incoming-calls',
  'adapters.memory': 'memory.builtin',
  'adapters.llm': 'llm.openai',
  'adapters.translation': 'none',
  'llm.openai.model': 'gpt-5.4-mini',
  'llm.openai.API_KEY': '[provided]',
  'screening.fit_criteria': 'Has a project starting within three months',
  'screening.greeting': '',
  'forward.number': '+442079460123',
  'forward.label': 'Studio desk',
  'recording.audio_default': true,
  'recording.announce': true,
};

const PHONE = {
  ...BASE,
  'reach.browser_voice': true,
  'voice_runtime.livekit.stt_provider': 'openai',
  'voice_runtime.livekit.tts_voice': 'alloy',
  'voice_runtime.livekit.reuse_model_for_speech': true,
  'voice_runtime.livekit.fetch_server': true,
  'reach.phone': true,
  'adapters.channel': 'channel.phone-twilio',
  'adapters.numbers': 'numbers.twilio',
  'adapters.voice_runtime': 'voice_runtime.carrier_speech',
  'numbers.twilio.ACCOUNT_SID': '[provided]',
  'numbers.twilio.AUTH_TOKEN': '[provided]',
  'numbers.twilio.number_choice': 'search_and_buy',
  'numbers.twilio.country': 'US',
  'numbers.twilio.area_code': '',
};

const ids = (answers: Record<string, string | boolean>) =>
  buildWizardPlan(registry, presetOf(answers), answers).steps.map((step) => step.id);

/** The steps of `all` that are in `wanted`, in the order the plan has them. */
const pick = (all: readonly string[], wanted: readonly string[]) => all.filter((id) => wanted.includes(id));

describe('the wizard plan with the S1 steps (S1.124)', () => {
  it('step order and skipping', () => {
    const milestones = [
      'identity',
      'llm.openai.model',
      'llm.openai.api_key',
      'screening',
      'forward_target',
      'recording',
      'reach',
      'voice_runtime.livekit.speech_provider',
      'voice_runtime.livekit.speech_key',
      'voice_runtime.livekit.server_binary',
      'adapters.voice_runtime',
      'voice_runtime.carrier_speech.voice_runtime.carrier_speech',
      'numbers.twilio.account',
      'numbers.twilio.number',
      'channel.phone-twilio.calls',
      'phone_number',
      'public_address',
      'review',
      'apply',
      'verify',
    ];
    const phone = ids(PHONE);
    expect(pick(phone, milestones)).toEqual(milestones);
    expect(phone.slice(-3)).toEqual(['review', 'apply', 'verify']);
    // Every adapter choice that is not about reaching the receptionist comes before screening.
    expect(phone.indexOf('adapters.llm')).toBeLessThan(phone.indexOf('screening'));
    expect(phone.indexOf('adapters.channel')).toBeGreaterThan(phone.indexOf('reach'));

    // The phone path's three adapters follow from the one answer: they are not asked again.
    const plan = buildWizardPlan(registry, presetOf(PHONE), { ...BASE, 'reach.phone': true });
    const choice = (id: string) => plan.steps.find((step) => step.id === id)?.fields[0];
    expect(choice('carrier')).toMatchObject({ default: 'plivo', choices: ['plivo', 'twilio'] });
    expect(choice('adapters.channel')).toMatchObject({ default: 'channel.phone-plivo', silent: true });
    expect(choice('adapters.numbers')).toMatchObject({ default: 'numbers.plivo', silent: true });
    expect(choice('adapters.voice_runtime')).toMatchObject({ default: 'voice_runtime.carrier_speech', silent: true });

    // Terminal only: no carrier account, no number, no public address.
    const terminal = ids({ ...BASE, 'reach.phone': false, 'adapters.voice_runtime': 'none' });
    for (const skipped of [
      'voice_runtime.livekit.speech_provider',
      'voice_runtime.livekit.speech_key',
      'voice_runtime.livekit.server_binary',
      'numbers.twilio.account',
      'numbers.twilio.number',
      'channel.phone-twilio.calls',
      'phone_number',
      'public_address',
    ]) {
      expect(terminal).not.toContain(skipped);
    }
    expect(pick(terminal, milestones)).toEqual(milestones.filter((id) => terminal.includes(id)));
    // Browser voice without the phone: its steps, and no carrier account.
    const browser = ids({ ...BASE, 'reach.browser_voice': true, 'reach.phone': false });
    expect(browser).toContain('voice_runtime.livekit.speech_key');
    expect(browser).not.toContain('numbers.twilio.account');
    // Local voice chosen as the active runtime: its steps are asked once, as that choice's own.
    const active = ids({
      ...BASE,
      'reach.browser_voice': true,
      'reach.phone': false,
      'adapters.voice_runtime': 'voice_runtime.livekit',
    });
    expect(active.filter((id) => id === 'voice_runtime.livekit.speech_key')).toHaveLength(1);
    expect(active.indexOf('voice_runtime.livekit.speech_key')).toBeGreaterThan(
      active.indexOf('adapters.voice_runtime'),
    );
    // No model chosen: no model steps.
    expect(ids({ ...BASE, 'adapters.llm': 'none' })).not.toContain('llm.openai.model');
    // A number that is skipped is not staged, and the address is still asked: the channel has routes.
    const skipped = ids({ ...PHONE, 'numbers.twilio.number_choice': 'skip' });
    expect(skipped).not.toContain('phone_number');
    expect(skipped).toContain('public_address');

    // The plan is plain data: it survives JSON unchanged.
    const built = buildWizardPlan(registry, presetOf(PHONE), PHONE);
    expect(JSON.parse(JSON.stringify(built))).toEqual(built);
    // No step of the plan offers a way to let the receptionist respond on its own.
    expect(JSON.stringify(built)).not.toContain('may_respond');
  });
});
