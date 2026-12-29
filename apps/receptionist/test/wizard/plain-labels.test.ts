// PANT-2740: every option of the setup wizard reads by a plain label, never by its raw id, in the
// browser (`wizard.next`, which the operator UI draws) and at the terminal (the line prompter). The ids
// stay the answers, and stay available on request. Findings f06, f09, f11, f27 and f35 of the persona
// simulation (docs/research/persona-sim.md): fourteen of thirty simulated operators stopped at options
// shown as `cloudflared`, `llm.google` or `memory.mcp`, and at network terms around them.
import { PassThrough } from 'node:stream';
import type { Answers } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { ADAPTER_LABELS, PROVIDER_NAMED_FIELD } from '../../src/adapters/labels.js';
import { createLinePrompter } from '../../src/cli/prompt.js';
import { createAdapterMechanism } from '../../src/core/main.js';
import { answerFor } from '../../src/wizard/options.js';
import { type AnswerValue, buildWizardPlan, type PlanField, type PlanStep } from '../../src/wizard/plan.js';
import { presetOf } from '../../src/wizard/steps/core.js';

const registry = createAdapterMechanism({ env: {} }).registry;
const adapterIds = registry.capabilities.flatMap((capability) => registry.byCapability(capability).map((a) => a.id));

/** A small, fixed pseudo-random sequence, so every run walks the same paths. */
function sequence(seed: number): (n: number) => number {
  let state = seed;
  return (n) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state % n;
  };
}

/** A usable answer to a text field, for a walk that only looks at the screens. */
function textAnswer(field: PlanField): string {
  if (typeof field.default === 'string') return field.default;
  if (typeof field.suggested === 'string') return field.suggested;
  const name = field.name.toLowerCase();
  if (name === 'slug') return 'example-desk';
  const assistant = /^assistant\.(\d)\.name$/.exec(name);
  if (assistant !== null) return `Example ${assistant[1]}`;
  if (/binary|folder|path|command/.test(name)) return '/var/lib/example';
  if (/url|server|feed/.test(name)) return 'https://desk.example.com';
  if (/number|existing|forward/.test(name)) return '+15555550100';
  if (/invite_address|email/.test(name)) return 'desk@example.com';
  if (/ssh_host/.test(name)) return 'example-host';
  if (/concurrent|calls$/.test(name)) return '2';
  if (/area_code/.test(name)) return '';
  if (/country/.test(name)) return 'US';
  return field.required ? 'Example' : '';
}

/** Where walks start, so that each part of the setup is walked: the phone path, piece by piece, a server, the less common integrations. */
const STARTS: readonly Answers[] = [
  {},
  { 'phone.skip': false, 'reach.phone': true, 'reach.browser_voice': false, 'reach.carrier': 'twilio' },
  { 'phone.skip': false, 'reach.phone': true, 'reach.browser_voice': false, 'reach.carrier': 'plivo' },
  { 'phone.skip': false, 'reach.phone': false, 'reach.browser_voice': true },
  { 'stack.recommended': false },
  // The voice choices grew (PANT-3533), which moved the random picks; memory over MCP is walked on purpose.
  { 'stack.recommended': false, 'adapters.memory': 'memory.mcp' },
  { 'where.skip': false, 'where.place': 'own-server' },
  { 'where.skip': false, 'where.place': 'this-machine', 'where.start_at_boot': true },
  { 'integrations.more': true, 'integrations.translation': true },
  { type: 'full', 'answers.enabled': true },
  { 'stack.recommended': false, 'adapters.memory': 'memory.mcp' },
];

/** Every step a person can see, over many walks through the setup, each choice taken at random. */
function walkedSteps(): PlanStep[] {
  const seen = new Map<string, PlanStep>();
  const keep = (steps: readonly PlanStep[]) => {
    for (const step of steps) seen.set(`${step.id}|${JSON.stringify(step)}`.slice(0, 4000), step);
  };
  for (let walk = 0; walk < 160; walk += 1) {
    const pick = sequence(walk + 1);
    // "Talk to it first" leaves the later pages out, so only some walks take it.
    const answers: Record<string, AnswerValue> = { 'talk.first': walk % 10 === 9, ...STARTS[walk % STARTS.length] };
    for (let shown = 0; shown < 120; shown += 1) {
      const plan = buildWizardPlan(registry, presetOf(answers), answers);
      keep(plan.steps);
      const step = plan.next;
      if (step === null) break;
      for (const field of step.fields) {
        if (answers[field.name] !== undefined) continue;
        // A silent field is not shown: it keeps its default, as in the browser and at the terminal.
        if (field.silent === true && field.default !== undefined) answers[field.name] = field.default;
        else if (field.kind === 'choice') answers[field.name] = field.choices?.[pick(field.choices.length)] ?? '';
        else if (field.kind === 'multi')
          answers[field.name] = (field.choices ?? []).filter((_, i) => i === 0 || pick(2) === 0).join(',');
        else if (field.kind === 'boolean') answers[field.name] = pick(2) === 0;
        else if (field.kind === 'secret') answers[field.name] = '[provided]';
        else answers[field.name] = textAnswer(field);
      }
      const after = buildWizardPlan(registry, presetOf(answers), answers);
      if (after.next?.id === step.id) {
        // Refused: take what Enter takes, as a person told the answer was not usable would.
        for (const field of step.fields) if (field.default !== undefined) answers[field.name] = field.default;
        if (buildWizardPlan(registry, presetOf(answers), answers).next?.id === step.id) break;
      }
    }
  }
  return [...seen.values()];
}

const STEPS = walkedSteps();

/** What the browser shows of a step: as StepForm, Field and StackList draw it, without "Technical names". */
function visibleText(step: PlanStep): { where: string; text: string }[] {
  const shown: { where: string; text: string }[] = [{ where: `${step.id} title`, text: step.title }];
  const help = step.stack ? step.help?.split('\n')[0] : step.help;
  if (help !== undefined) shown.push({ where: `${step.id} help`, text: help });
  for (const row of step.stack ?? []) {
    shown.push({ where: `${step.id} stack ${row.capability}`, text: `${row.label} ${row.adapterLabel}` });
    if (row.state === 'chosen') shown.push({ where: `${step.id} stack ${row.capability}`, text: row.recommendedLabel });
    if (row.note !== undefined) shown.push({ where: `${step.id} stack ${row.capability} note`, text: row.note });
  }
  for (const field of step.fields) {
    if (field.silent === true) continue;
    shown.push({ where: `${field.name} label`, text: field.label });
    if (field.help !== undefined) shown.push({ where: `${field.name} help`, text: field.help });
    if (PROVIDER_NAMED_FIELD.test(field.name)) continue;
    for (const option of field.options ?? []) {
      const text = [option.label, option.about, option.note].filter(Boolean).join(' ');
      shown.push({ where: `${field.name} option ${option.value}`, text });
    }
  }
  return shown;
}

/** An id-shaped choice: one with a dot, an underscore or a dash, or a tool's own name. */
const idShaped = (value: string) => /[._-]/.test(value) || ['cloudflared', 'systemd', 'podman'].includes(value);

/** The network and tool terms the personas stopped at (f06, f11, f12). */
const TERMS = /\b(cloudflared|systemd|podman|wss|stdio|MCP|reverse proxy|quick tunnel)\b|\(https|https and/;

describe('PANT-2740: every wizard option by a plain label', () => {
  it('walks most of the setup: the phone path, the stack piece by piece, every place and memory', () => {
    const ids = new Set(STEPS.map((step) => step.id));
    for (const id of [
      'type',
      'roles',
      'who_does_what',
      'answers_rules',
      'public_address',
      'where.place',
      'where.service',
      'operator_address.provider',
      'adapters.llm',
      'adapters.memory',
      'adapters.translation',
      'choice.stack',
      'storage_destination',
      'numbers.twilio.number',
      'memory.mcp.server',
    ]) {
      expect(ids, id).toContain(id);
    }
  });

  it('every adapter has a plain label and a line on what it is for', () => {
    for (const id of adapterIds) {
      const words = ADAPTER_LABELS[id];
      expect(words, id).toBeDefined();
      expect(words?.label, id).not.toBe(id);
      // Not id-shaped: no underscore, and not two lower-case words joined by a dot ("Cal.com" is a name).
      expect(words?.label, id).not.toMatch(/_|^[a-z-]+\.[a-z-]+$/);
      expect(words?.about?.length ?? 0, id).toBeGreaterThan(10);
    }
  });

  it('every choice of every step has a label that is not its raw id', () => {
    for (const step of STEPS) {
      for (const field of step.fields.filter((one) => one.kind === 'choice' || one.kind === 'multi')) {
        // The built options are the choices, in order; planned ones (PANT-3021) follow them and are no choice.
        const built = (field.options ?? []).filter((option) => option.planned === undefined);
        expect(
          built.map((option) => option.value),
          field.name,
        ).toEqual(field.choices);
        const planned = (field.options ?? []).map((option) => option.planned !== undefined);
        expect(planned, `${field.name}: planned options come last`).toEqual([...planned].sort((a, b) => +a - +b));
        if (PROVIDER_NAMED_FIELD.test(field.name)) continue;
        for (const option of field.options ?? []) {
          expect(option.label, `${field.name}: ${option.value}`).not.toBe(option.value);
        }
      }
    }
  });

  it('no raw id or network term is visible on any step in the browser', () => {
    const problems: string[] = [];
    for (const step of STEPS) {
      const values = step.fields
        .filter(
          (field) => (field.kind === 'choice' || field.kind === 'multi') && !PROVIDER_NAMED_FIELD.test(field.name),
        )
        .flatMap((field) => field.choices ?? [])
        .filter(idShaped);
      for (const { where, text } of visibleText(step)) {
        for (const id of [...adapterIds, ...values]) {
          if (new RegExp(`(^|[^\\w.-])${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\w-])`).test(text))
            problems.push(`${where}: shows ${id}`);
        }
        if (/\badapters\.\w/.test(text)) problems.push(`${where}: shows an answer key`);
        const term = text.match(TERMS);
        if (term !== null) problems.push(`${where}: says ${term[0]}`);
      }
    }
    expect([...new Set(problems)]).toEqual([]);
  });

  it('the recommended adapter is named by its label and marked among the options', () => {
    const answers: Answers = { brand: 'Example Desk', slug: 'example-desk', type: 'full', 'model.skip': false };
    const llm = buildWizardPlan(registry, presetOf(answers), answers).steps.find((s) => s.id === 'adapters.llm');
    expect(llm?.help).toContain('Not sure? Google Gemini is recommended: ');
    const google = llm?.fields[0]?.options?.find((option) => option.value === 'llm.google');
    expect(google).toMatchObject({ label: 'Google Gemini (recommended)' });
    expect(google?.about).toMatch(/hosted by Google/);
    // What it typically costs as an amount (PANT-3459), then the speed from the stack's notes.
    expect(google?.note).toMatch(
      /^Cost: about \$\d+\.\d\d for 100 conversations, at typical prices as of \w+ \d{4}\. Speed: fast\.$/,
    );
  });
});

/** The line prompter on in-memory streams: the piped lines in, and what it wrote. */
function piped(lines: readonly string[]) {
  const input = new PassThrough();
  const output = new PassThrough();
  const screen = { text: '' };
  output.on('data', (chunk: Buffer) => {
    screen.text += chunk.toString('utf8');
  });
  input.end(lines.map((line) => `${line}\n`).join(''));
  return { prompter: createLinePrompter({ input, output }), screen };
}

describe('PANT-2740: the terminal shows labels, and the ids on "?"', () => {
  const where = STEPS.find((step) => step.id === 'public_address');
  const provider = where?.fields.find((field) => field.name === 'public_address.provider') as PlanField;

  it('a choice is listed by number and label, and no question carries its key (PANT-2741)', async () => {
    const { prompter, screen } = piped(['']);
    expect(await prompter.ask(provider, () => undefined)).toBe('cloudflared');
    expect(screen.text).toContain('How the phone company reaches this machine\n');
    expect(screen.text).toContain('  1. A free temporary link (recommended): Through Cloudflare.');
    expect(screen.text).toContain('  2. A free fixed address: Through Tailscale.');
    expect(screen.text).toContain('Type a number, or ? for the technical names [1]: ');
    expect(screen.text).not.toMatch(/cloudflared|own_url|public_address/);

    const slug = piped(['example-desk']);
    await slug.prompter.ask(
      { name: 'slug', label: 'Short name for commands', kind: 'text', required: true },
      () => undefined,
    );
    expect(slug.screen.text).toBe('Short name for commands: \n');
  });

  it('"?" lists the technical names, and a number, a label or an id is taken', async () => {
    const { prompter, screen } = piped(['?', '3', 'your own web address', 'cloudflared', 'nine']);
    expect(await prompter.ask(provider, () => undefined)).toBe('own_url');
    expect(screen.text).toContain('  1. cloudflared\n  2. tailscale\n  3. own_url\n');
    expect(await prompter.ask(provider, () => undefined)).toBe('own_url');
    expect(await prompter.ask(provider, () => undefined)).toBe('cloudflared');
    await expect(prompter.ask(provider, () => undefined)).rejects.toThrow();
    expect(screen.text).toContain('Choose one of the numbers 1 to 3.');
  });

  it('answers are matched by label without regard to case or the recommended mark', () => {
    const options = provider.options ?? [];
    expect(answerFor(options, 'A free temporary link')).toBe('cloudflared');
    expect(answerFor(options, 'A FREE TEMPORARY LINK (RECOMMENDED)')).toBe('cloudflared');
    expect(answerFor(options, '4')).toBeUndefined();
  });
});
