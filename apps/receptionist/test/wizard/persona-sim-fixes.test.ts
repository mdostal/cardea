// PANT-2702 (S11.20): the top findings of the persona simulation (docs/research/persona-sim.md), fixed
// in copy, order and defaults. Each test names the finding it keeps fixed.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createAdapterMechanism } from '../../src/core/main.js';
import { buildWizardPlan } from '../../src/wizard/plan.js';
import { IDENTITY_STEP, identityStep, presetOf, SETUP_CHOICES, TYPE_STEP } from '../../src/wizard/steps/core.js';
import { PUBLIC_ADDRESS_STEP } from '../../src/wizard/steps/phone.js';
import { REACH_STEP } from '../../src/wizard/steps/reach.js';

const registry = createAdapterMechanism({ env: {} }).registry;
const readme = readFileSync(new URL('../../../../README.md', import.meta.url), 'utf8');

/** The text of one `##` section of the README. */
function section(title: string): string {
  const [, rest = ''] = readme.split(`\n## ${title}\n`);
  return rest.split('\n## ')[0] ?? '';
}

const stepOf = (answers: Record<string, string | boolean>, id: string) =>
  buildWizardPlan(registry, presetOf(answers), answers).steps.find((step) => step.id === id);

describe('persona simulation fixes (S11.20)', () => {
  it('f01: the install section holds the install, not the Pantheon vision', () => {
    const install = section('Install in five minutes');
    for (const name of ['Pantheon', 'Rolodex', 'Mnemosyne', 'Consus', 'Janus', 'Portunus', 'Heimdall']) {
      expect(install, name).not.toContain(name);
    }
    expect(install).not.toMatch(/npm ci|git clone|Node 24/);
    // Download then run, which leaves a file to read first (PANT-4968). The one line that handed the download
    // straight to a shell is gone (PANT-4975). Nothing else is typed: the rest is in the browser (PANT-3452).
    expect(install.match(/curl -fsSL\S* /g)).toEqual(['curl -fsSLO ']);
    expect(install).not.toContain('--browser');
    expect(install).toContain('in your browser');
    expect(section('Install from a clone')).toContain('Open a terminal in the folder you cloned Cardea into');
    // The vision moved out of the README to docs/original-vision.md (PANT-3696).
    expect(readme).not.toContain('## The original vision');
    expect(readFileSync(new URL('../../../../docs/original-vision.md', import.meta.url), 'utf8')).toContain('Rolodex');
  });

  it('f03: the name callers hear comes first, then a short name for commands with an example', () => {
    expect(IDENTITY_STEP.fields.map((field) => [field.name, field.label])).toEqual([
      ['brand', 'Business or personal name'],
      ['slug', 'Short name'],
      ['blurb', 'What it is for, in one line'],
    ]);
    // The short name is filled in from the name, and the help never says "slug".
    expect(identityStep({ brand: 'Example Tax Desk' }).fields[1]?.suggested).toBe('example-tax-desk');
    for (const words of [IDENTITY_STEP.help, ...IDENTITY_STEP.fields.map((field) => field.help)])
      expect(words ?? '').not.toContain('slug');
    // The example in the help is itself a usable answer.
    expect(IDENTITY_STEP.check?.({ slug: 'example-tax-desk', brand: 'Example Tax Desk', blurb: '' })).toBeUndefined();
    expect(stepOf({}, 'identity')?.fields[0]?.name).toBe('brand');
  });

  it('f02: each type says in plain words what it does and when to choose it', () => {
    const help = TYPE_STEP.help ?? '';
    expect(help).not.toMatch(/\((basic|responding)\)/);
    expect(help).not.toContain('turn responding on');
    // Since PANT-2740 each type is an option with a plain label and what it does.
    const options = stepOf({}, 'type')?.fields[0]?.options ?? [];
    expect(options.map((option) => [option.value, option.label])).toEqual([
      ['incoming-calls', 'Take messages and put chosen callers through'],
      ['full', 'Screen my calls'],
      ['internal-call-centre', 'Answer for a team'],
      ['cautious-screener', 'Screen suspected scams'],
    ]);
    expect(options[0]?.about).toContain('Takes messages');
    expect(options[1]?.about).toContain('public knowledge');
  });

  it('f05: the phone is the first question of how people reach it, and its no reads "not now"', () => {
    expect(REACH_STEP.fields.map((field) => field.name)).toEqual(['reach.phone', 'reach.browser_voice']);
    expect(REACH_STEP.fields[0]?.labels).toEqual({ yes: 'yes, set up a phone number', no: 'not now' });
    expect(REACH_STEP.help?.split('\n')[0]).toMatch(/^By phone:/);
    // Enter through setup still gives a receptionist reached by the terminal only (B6.6).
    expect(REACH_STEP.fields.every((field) => field.default === false)).toBe(true);
  });

  it('f08, f09, f11, f17: an adapter step names the piece, says what it is for and which one is recommended', () => {
    // The less common integrations open their pickers once ticked under "More integrations" (PANT-3161).
    const answers = {
      brand: 'Example Desk',
      slug: 'example-desk',
      type: 'full',
      'model.skip': false,
      'integrations.more': true,
      'integrations.outreach_check': true,
      'integrations.notes_source': true,
    };
    const llm = stepOf(answers, 'adapters.llm');
    expect(llm?.title).toBe('Choose the conversation model');
    expect(llm?.fields[0]?.label).toBe('Conversation model');
    const llmHelp = llm?.help?.split('\n') ?? [];
    expect(llmHelp[0]).toBe(
      'Cardea itself runs on this computer either way; this is only about which AI it uses to think.',
    );
    expect(llmHelp[1]).toMatch(/^The AI your assistant thinks and talks with/);
    expect(llmHelp[2]).toMatch(/^Not sure\? Google Gemini is recommended: /);
    const outreach = stepOf(answers, 'adapters.outreach_check');
    expect(outreach?.title).toBe('Choose the sales outreach tool');
    expect(outreach?.help).toContain('For people who run cold outreach campaigns');
    expect(outreach?.help).toContain('Optional: leave it on None if you do not need it.');
    expect(stepOf(answers, 'adapters.notes_source')?.title).toBe('Choose the meeting notes service');
    expect(stepOf(answers, 'adapters.memory')?.help?.split('\n')[0]).toBe(
      'Where Cardea keeps what it learns about each caller.',
    );
    // No adapter step of the plan is titled by a raw capability id any more.
    const all = buildWizardPlan(registry, presetOf(answers), answers).steps;
    for (const step of all.filter((one) => one.id.startsWith('adapters.'))) {
      expect(step.title, step.id).not.toMatch(/ adapter$/);
    }
  });

  it('f06: the public address says in plain words what it is, names the easy choice, and keeps the facts', () => {
    const help = PUBLIC_ADDRESS_STEP.help ?? '';
    expect(help).not.toContain('wss');
    expect(help).not.toContain('(https');
    expect(help).toContain('Not sure? Keep the free link.');
    expect(help).toContain('points your number at the new link each time it');
    expect(help).toContain('Cloudflare does not promise it is always up.');
    expect(help).not.toMatch(/reverse proxy|quick tunnel|cloudflared|own_url/);
    expect(PUBLIC_ADDRESS_STEP.fields[0]?.label).toBe('How the phone company reaches this machine');
    expect(PUBLIC_ADDRESS_STEP.fields[0]?.default).toBe('cloudflared');
  });

  it('f07: the character choice says what a character is and that it is optional', () => {
    const help = SETUP_CHOICES.find((choice) => choice.id === 'character')?.help ?? '';
    expect(help).toMatch(/^A face gives it a picture for video meetings and a voice of its own/);
    expect(help).toContain('Most people skip this');
    expect(help).not.toContain('Flayr');
  });
});
