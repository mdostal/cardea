// R0.16, R0.3: the simplest path (B6.6). Three answers and Enter through the rest give a working
// receptionist with the built-in memory and nothing else; doctor passes and the service starts.
import { describe, expect, it } from 'vitest';
import { startService } from '../../src/core/main.js';
import { createLogger } from '../../src/log/logger.js';
import { checkStoredSettings } from '../../src/settings/service.js';
import { collectAnswers } from '../../src/wizard/setup.js';
import { secretsEnv, setupHome } from './setup-support.js';
import { IDENTITY, scriptedPrompter } from './support.js';

// These tests build several databases each; a saturated host needs the headroom.
describe('R0.16 wizard: the simplest path', { timeout: 120_000 }, () => {
  it('three answers give a startable receptionist', async () => {
    const h = setupHome();
    // A person types the assistant's name, the business and its short name, leaves the model for later, and
    // presses Enter at every other question.
    const prompter = scriptedPrompter({ ...IDENTITY, 'model.skip': true });
    const init = await h.run(['init'], (answers) =>
      collectAnswers({ registry: h.mechanism.registry, prompter, answers }),
    );
    expect(init.err).toBe('');
    expect(init.code).toBe(0);
    expect(init.out).toBe(
      [
        `home: ${h.home}`,
        'receptionist: studio',
        'created: home, registry, operator token, receptionist',
        'existed: none',
        'unavailable: email',
        'problems: none',
        'slug    role        assistants  key_commands',
        'studio  Front desk  ["Nora"]    []',
        'Next: cardea receptionist list',
        '',
      ].join('\n'),
    );
    // Three typed answers; everything else was a question answered with Enter. No protected value was asked.
    expect(prompter.asked).toEqual([
      'assistant.1.name',
      'assistant.1.manner',
      'assistant.1.more',
      // Enter keeps the front desk and its public information (PANT-3395).
      'roles',
      'brand',
      'slug',
      'role.external-receptionist.knowledge',
      'model.skip',
      'talk.first',
      // Enter skips the phone and "Where it runs" (PANT-3162, walkthrough #3): no number, no key.
      'phone.skip',
      'where.skip',
      'integrations.skip',
      // One checklist; nothing ticked, so no picker opens and "More integrations" stays closed.
      'integrations.calendar',
      'integrations.booking',
      'integrations.more',
      'character.skip',
      'character.mode',
      'type',
      'room_sound.choice',
      'stack.recommended',
      'screening.fit_criteria',
      'screening.greeting',
      'sellers.handling',
      'forward.number',
      'forward.label',
      'persona.sound',
      'persona.offers',
      'context_asks.now',
      'answers.enabled',
      'recording.audio_default',
      'recording.wording',
    ]);
    expect(prompter.problems).toEqual([]);
    expect(secretsEnv(h.home)).not.toContain('CARDEA_SECRET__');

    // A receptionist of the default type with the built-in memory and no other adapter. It records
    // because the suggested answer was taken, callers are told, and it does not respond on its own.
    const settings = await h.settings('studio');
    expect(settings).toMatchObject({
      type: 'full',
      level: 'responding',
      response_rules: { may_respond: false },
      recording: { audio_default: true, per_call_override: true, announce: true },
    });
    const adapters = settings.adapters as Record<string, unknown>;
    expect(adapters.memory).toEqual({ id: 'memory.builtin', settings: {} });
    expect(
      Object.entries(adapters).filter(([capability, choice]) => capability !== 'memory' && choice !== null),
    ).toEqual([]);
    expect((await h.rows()).map((row) => [row.slug, row.brand, row.blurb, row.state])).toEqual([
      ['studio', 'Example Studio', '', 'ready'],
    ]);

    // doctor: every adapter check passes and the stored settings are usable by this build.
    const findings = await h.mechanism.doctor(h.home);
    expect(findings.length).toBeGreaterThan(0);
    expect(findings.filter((finding) => finding.level === 'fail' || finding.level === 'warn')).toEqual([]);
    expect(await checkStoredSettings(h.home, h.mechanism.registry)).toEqual({ ready: ['studio'], blocked: [] });
    const check = await h.run(['adapters', 'check', 'studio', 'secrets']);
    expect(check.code).toBe(0);

    // start: the operator service comes up and answers.
    const service = await startService({
      home: h.home,
      env: {},
      config: { operator: { host: '127.0.0.1', port: 0 } },
      logger: createLogger({ level: 'silent' }),
    });
    try {
      expect(service.receptionists).toEqual([{ slug: 'studio', brand: 'Example Studio', state: 'ready' }]);
      const health = await service.listeners.operator.inject({ method: 'GET', url: '/health' });
      expect(health.statusCode).toBe(200);
      expect(health.json()).toMatchObject({ status: 'ok', service: 'cardea' });
    } finally {
      await service.close();
    }
    // And the receptionist is still listed as ready.
    const list = await h.run(['receptionist', 'list']);
    expect(list.out).toBe(
      [
        'slug    brand           name              named  state',
        'studio  Example Studio  Nora, front desk  false  ready',
        '',
      ].join('\n'),
    );
  });

  it('the same three answers as flags, with the recording choice, need no terminal', async () => {
    const h = setupHome();
    const init = await h.run([
      'init',
      '--yes',
      '--receptionist',
      'studio',
      '--brand',
      'Example Studio',
      '--blurb',
      'Design consulting.',
      '--record-audio',
    ]);
    expect(init.err).toBe('');
    expect(await h.settings('studio')).toMatchObject({
      type: 'full',
      recording: { audio_default: true, announce: true },
      adapters: { memory: { id: 'memory.builtin', settings: {} }, llm: null, numbers: null },
    });

    // Without the recording choice a script is refused, naming the field, and nothing is created.
    const refused = await h.run(['receptionist', 'add', 'personal', '--yes', '--brand', 'B', '--blurb', 'b']);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('recording.audio_default has no answer');
    expect(refused.err).toContain('Nothing was created.');
    expect((await h.rows()).map((row) => row.slug)).toEqual(['studio']);
  });
});
