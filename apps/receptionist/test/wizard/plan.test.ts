import type { Answers } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { NOT_AVAILABLE } from '../../src/capabilities.js';
import {
  buildWizardPlan,
  fieldProblem,
  NO_ADAPTER,
  type PlanStep,
  stepProblems,
  type TypePreset,
} from '../../src/wizard/plan.js';
import { presetOf, TYPE_PRESETS } from '../../src/wizard/steps/core.js';
import { IDENTITY, MODEL_DEFAULTS, ROLE_DEFAULTS, testAdapter, testRegistry, WHERE_DEFAULTS } from './support.js';

const ids = (steps: readonly PlanStep[]) => steps.map((step) => step.id);
const preset = (id: string): TypePreset => presetOf({ type: id });
const field = (steps: readonly PlanStep[], name: string) =>
  steps.flatMap((step) => step.fields).find((candidate) => candidate.name === name);

const CHOSEN = {
  ...IDENTITY,
  type: 'incoming-calls',
  'adapters.memory': 'memory.builtin',
  'adapters.numbers': 'numbers.alpha',
};

describe('R0.16 wizard plan (B6.1, B6.7)', () => {
  it('step order', () => {
    const registry = testRegistry();
    const incoming = preset('incoming-calls');

    // Before anything is answered: the fixed steps and one adapter choice per served capability.
    const first = buildWizardPlan(registry, incoming, {});
    expect(ids(first.steps)).toEqual([
      'assistant.1',
      'roles',
      'identity',
      'knowledge',
      'who_does_what',
      'choice.model',
      'talk_first',
      'choice.phone',
      'reach',
      'adapters.numbers',
      'choice.where',
      'where.place',
      'where.start_at_boot',
      'operator_address.provider',
      'adapters.memory',
      'choice.integrations',
      'choice.character',
      'character',
      'type',
      'room_sound',
      'choice.stack',
      'storage_destination',
      'screening',
      'forward_target',
      'sound',
      'context_asks_now',
      'recording',
      'review',
      'apply',
      'verify',
    ]);
    expect(first.next?.id).toBe('assistant.1');
    expect(first.steps.find((step) => step.id === 'identity')?.fields.map((f) => f.name)).toEqual([
      'brand',
      'slug',
      'blurb',
    ]);

    const full = buildWizardPlan(registry, incoming, { ...CHOSEN, 'numbers.alpha.plan': 'local' });
    expect(ids(full.steps)).toEqual([
      'assistant.1',
      'roles',
      'identity',
      'knowledge',
      'who_does_what',
      'choice.model',
      'talk_first',
      'choice.phone',
      'reach',
      'adapters.numbers',
      'numbers.alpha.account',
      'numbers.alpha.region',
      'choice.where',
      'where.place',
      'where.start_at_boot',
      'operator_address.provider',
      'adapters.memory',
      'memory.builtin.info',
      'choice.integrations',
      'choice.character',
      'character',
      'type',
      'room_sound',
      'choice.stack',
      'storage_destination',
      'screening',
      'forward_target',
      'sound',
      'context_asks_now',
      'recording',
      'review',
      'apply',
      'verify',
    ]);
    // An adapter's fields sit under the adapter's id in the answers document.
    expect(full.steps.find((step) => step.id === 'numbers.alpha.account')?.fields.map((f) => f.name)).toEqual([
      'numbers.alpha.ACCOUNT_KEY',
      'numbers.alpha.plan',
    ]);

    // `next` walks that order as answers arrive, and is null once nothing is left to answer.
    const walk = (answers: Answers) => buildWizardPlan(registry, incoming, answers).next?.id;
    const named = {
      'assistant.1.name': 'Nora',
      'assistant.1.manner': 'warm',
      'assistant.1.slug': '',
      'assistant.1.more': false,
    };
    expect(walk(named)).toBe('roles');
    const role = { ...named, roles: 'external-receptionist' };
    expect(walk(role)).toBe('identity');
    const who = { ...role, ...IDENTITY };
    expect(walk(who)).toBe('knowledge');
    const knows = { ...who, 'role.external-receptionist.knowledge': 'public' };
    expect(walk(knows)).toBe('who_does_what');
    const paired = {
      ...knows,
      'role.external-receptionist.assistants': 'nora',
      'role.external-receptionist.usual': 'nora',
    };
    expect(walk(paired)).toBe('choice.model');
    const model = { ...paired, 'model.skip': false };
    // One model question (PANT-3459): after "set up now" comes the test talk, with no "Where the model runs".
    expect(walk(model)).toBe('talk_first');
    const typed = { ...model, 'talk.first': false, type: 'incoming-calls' };
    expect(walk(typed)).toBe('choice.phone');
    const phone = { ...typed, 'phone.skip': false };
    expect(walk(phone)).toBe('reach');
    const reached = { ...phone, 'reach.browser_voice': false, 'reach.phone': false };
    expect(walk(reached)).toBe('adapters.numbers');
    const chosen = { ...reached, 'adapters.numbers': 'numbers.alpha' };
    expect(walk(chosen)).toBe('numbers.alpha.account');
    const account = { ...chosen, 'numbers.alpha.ACCOUNT_KEY': '[provided]', 'numbers.alpha.plan': 'local' };
    expect(walk(account)).toBe('numbers.alpha.region');
    const region = { ...account, 'numbers.alpha.region': 'ny' };
    expect(walk(region)).toBe('choice.where');
    const where = { ...region, 'where.skip': false };
    expect(walk(where)).toBe('where.place');
    const place = { ...where, 'where.place': 'this-machine' };
    expect(walk(place)).toBe('where.start_at_boot');
    const boot = { ...place, 'where.start_at_boot': false };
    expect(walk(boot)).toBe('operator_address.provider');
    const memory = { ...boot, 'operator_address.provider': 'none', 'adapters.memory': 'memory.builtin' };
    expect(walk(memory)).toBe('choice.integrations');
    const integrations = { ...memory, 'integrations.skip': false };
    expect(walk(integrations)).toBe('choice.character');
    const character = { ...integrations, 'character.skip': false, 'character.mode': 'none' };
    expect(walk(character)).toBe('room_sound');
    const sound = {
      ...character,
      'room_sound.choice': 'none',
      'room_sound.kinds': 'home',
      'room_sound.level_dbfs': '-30',
    };
    expect(walk(sound)).toBe('choice.stack');
    // How it is built: Enter takes the recommended set, and the storage it recommends is filled in silently.
    const stack = { ...sound, 'stack.recommended': true };
    expect(walk(stack)).toBe('storage_destination');
    const storage = { ...stack, 'storage.adapter': 'storage.local' };
    expect(walk(storage)).toBe('screening');
    const screened = {
      ...storage,
      'screening.fit_criteria': '',
      'screening.greeting': '',
      'sellers.handling': 'hear_out',
    };
    expect(walk(screened)).toBe('forward_target');
    const forwarded = { ...screened, 'forward.number': '', 'forward.label': 'the owner' };
    expect(walk(forwarded)).toBe('sound');
    // How it sounds (PANT-3007): Enter takes casual and human, and no offers of its own.
    const sounded = { ...forwarded, 'persona.sound': 'casual', 'persona.offers': '' };
    expect(walk(sounded)).toBe('context_asks_now');
    // Asking for context first (PANT-2946): yes asks the lines, each optional; Enter (no) asks nothing more.
    const writes = { ...sounded, 'context_asks.now': true };
    expect(walk(writes)).toBe('context_asks');
    expect(buildWizardPlan(registry, incoming, writes).next?.fields.map((f) => f.name)).toEqual([
      'context_asks.opening',
      'context_asks.compensation',
      'context_asks.scope',
      'context_asks.role',
      'context_asks.general',
      'context_asks.async_video',
      'context_asks.screener_call',
      'context_asks.closing',
    ]);
    const blank = Object.fromEntries(
      ['opening', 'compensation', 'scope', 'role', 'general', 'async_video', 'screener_call', 'closing'].map((k) => [
        `context_asks.${k}`,
        '',
      ]),
    );
    expect(walk({ ...writes, ...blank })).toBe('recording');
    // A line on two lines is refused by the step itself, naming the setting.
    const twoLines = { ...writes, ...blank, 'context_asks.opening': 'Thanks for writing.\nOne question first.' };
    expect(walk(twoLines)).toBe('context_asks');
    expect(stepProblems(registry, incoming, 'context_asks', twoLines)).toEqual([
      'context_asks: context_asks.opening must be 1 to 400 characters on one line.',
    ]);
    const later = { ...sounded, 'context_asks.now': false };
    expect(walk(later)).toBe('recording');
    const done = {
      ...later,
      'recording.audio_default': true,
      'recording.announce': true,
      'recording.wording': 'short',
      'recording.own_sentence': '',
    };
    expect(buildWizardPlan(registry, incoming, done).next).toBeNull();

    // A capability left without an adapter contributes no steps.
    const none = buildWizardPlan(registry, incoming, { ...CHOSEN, 'adapters.numbers': NO_ADAPTER });
    expect(ids(none.steps)).not.toContain('numbers.alpha.account');
  });

  it('unavailable capability is skipped', () => {
    const plan = buildWizardPlan(testRegistry(), preset('incoming-calls'), CHOSEN);
    // The type asks about every capability but secrets; only memory and numbers have an adapter here.
    expect(plan.unavailable).toEqual([
      'llm',
      'stt',
      'tts',
      'channel',
      'voice_runtime',
      'calendar',
      'booking',
      'email',
      'translation',
      'embeddings',
      'notes_source',
      'character',
      'outreach_check',
      'contacts_sink',
      'crm',
      'contact_check',
      'lookup',
      'phone_agent',
      'send_approvals',
    ]);
    for (const capability of plan.unavailable) {
      expect(ids(plan.steps)).not.toContain(`adapters.${capability}`);
      expect(field(plan.steps, `adapters.${capability}`)).toBeUndefined();
    }
    expect(NOT_AVAILABLE).toBe('not available in this version');
    // Nothing unavailable stands in the way: the plan still completes.
    expect(ids(plan.steps).slice(-3)).toEqual(['review', 'apply', 'verify']);
  });

  it('when filters', () => {
    const registry = testRegistry();
    const incoming = preset('incoming-calls');
    const local = buildWizardPlan(registry, incoming, { ...CHOSEN, 'numbers.alpha.plan': 'local' });
    const national = buildWizardPlan(registry, incoming, { ...CHOSEN, 'numbers.alpha.plan': 'national' });
    expect(ids(local.steps)).toContain('numbers.alpha.region');
    expect(ids(national.steps)).not.toContain('numbers.alpha.region');
    // `when` saw the adapter's own field name (`plan`), not the key in the answers document; so does `check`.
    const answered = { ...CHOSEN, 'numbers.alpha.plan': 'local', 'numbers.alpha.region': 'New York' };
    expect(stepProblems(registry, incoming, 'numbers.alpha.region', answered)).toEqual([
      'numbers.alpha.region: region is two letters, like "ny".',
    ]);
    // Another adapter's answer with the same field name does not show the step.
    expect(ids(buildWizardPlan(registry, incoming, { ...CHOSEN, 'memory.builtin.plan': 'local' }).steps)).not.toContain(
      'numbers.alpha.region',
    );
  });

  it('plan is serialisable', () => {
    for (const type of TYPE_PRESETS) {
      for (const answers of [{}, CHOSEN, { ...CHOSEN, 'numbers.alpha.plan': 'local' }]) {
        const plan = buildWizardPlan(testRegistry(), type, answers);
        expect(JSON.parse(JSON.stringify(plan))).toEqual(plan);
        // Data only: no step carries its `when` or `check`.
        for (const step of plan.steps) {
          expect(Object.values(step).some((value) => typeof value === 'function')).toBe(false);
        }
      }
    }
    // Pure: the same input gives an equal plan and the answers are not changed.
    const answers = Object.freeze({ ...CHOSEN });
    const incoming = preset('incoming-calls');
    expect(buildWizardPlan(testRegistry(), incoming, answers)).toEqual(
      buildWizardPlan(testRegistry(), incoming, answers),
    );
  });

  it('a name outside a list that offers "other" is told how to give it', () => {
    const model = { name: 'llm.example.model', label: 'Model', kind: 'choice', required: true } as const;
    expect(fieldProblem({ ...model, choices: ['small', 'other'] }, 'big')).toBe(
      'llm.example.model must be one of: small, other. For any other, answer "other" and set llm.example.model_other to its name.',
    );
    expect(fieldProblem({ ...model, choices: ['small'] }, 'big')).toBe('llm.example.model must be one of: small.');
  });

  it('internal-call-centre asks for memory with no default', () => {
    const registry = testRegistry();
    expect(TYPE_PRESETS.map((type) => [type.id, type.level])).toEqual([
      ['incoming-calls', 'basic'],
      ['full', 'responding'],
      ['internal-call-centre', 'responding'],
      ['cautious-screener', 'basic'],
    ]);

    const centre = buildWizardPlan(registry, preset('internal-call-centre'), {
      ...IDENTITY,
      type: 'internal-call-centre',
      ...ROLE_DEFAULTS,
      ...MODEL_DEFAULTS,
      'phone.skip': true,
      'where.skip': false,
      ...WHERE_DEFAULTS,
      'storage.adapter': 'storage.local',
    });
    const memory = field(centre.steps, 'adapters.memory');
    expect(memory).toMatchObject({ kind: 'choice', required: true, choices: ['memory.other', 'memory.builtin'] });
    expect(memory).not.toHaveProperty('default');
    expect(memory).not.toHaveProperty('suggested');
    // It is the next thing to answer, and "none" is not an answer.
    expect(centre.next?.id).toBe('adapters.memory');
    expect(
      stepProblems(registry, preset('internal-call-centre'), 'adapters.memory', {
        ...IDENTITY,
        type: 'internal-call-centre',
        'adapters.memory': NO_ADAPTER,
      }),
    ).toEqual(['adapters.memory must be one of: memory.other, memory.builtin.']);

    // The other types default memory to the built-in adapter.
    for (const type of ['incoming-calls', 'full']) {
      expect(field(buildWizardPlan(registry, preset(type), {}).steps, 'adapters.memory')?.default).toBe(
        'memory.builtin',
      );
    }
  });
});

describe('PANT-3163 every key may wait; refusals lead with the label', () => {
  const keyed = testAdapter('memory.keyed', [
    {
      id: 'space',
      title: 'Keyed memory',
      fields: [{ name: 'SPACE_KEY', label: 'Space key', kind: 'secret', required: true }],
    },
  ]);

  it('during setup every required key names the command that gives it later; a settings run only the carrier', () => {
    const registry = testRegistry([keyed]);
    const answers = { ...CHOSEN, 'adapters.memory': 'memory.keyed' };
    const setup = buildWizardPlan(registry, preset('incoming-calls'), answers);
    expect(field(setup.steps, 'memory.keyed.SPACE_KEY')?.later).toBe('memory');
    expect(field(setup.steps, 'numbers.alpha.ACCOUNT_KEY')?.later).toBe('numbers');

    const settings = buildWizardPlan(registry, preset('incoming-calls'), answers, 'memory');
    expect(field(settings.steps, 'memory.keyed.SPACE_KEY')).toMatchObject({ kind: 'secret' });
    expect(field(settings.steps, 'memory.keyed.SPACE_KEY')?.later).toBeUndefined();
  });

  it('an empty required answer is refused by the words the person read, the key after', () => {
    const slug = { name: 'slug', label: 'Short name for commands', kind: 'text', required: true } as const;
    expect(fieldProblem(slug, '')).toBe('Short name for commands is required (slug).');
    const asked = { name: 'meetings.invite_address', label: 'Invite address?', kind: 'text', required: true } as const;
    expect(fieldProblem(asked, ' ')).toBe('Invite address is required (meetings.invite_address).');
  });
});
