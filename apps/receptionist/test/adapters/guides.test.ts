// PANT-3360: every adapter that asks for a provider's key, and every server to rent, carries a guide in
// the one shared shape: what it costs, numbered steps with the exact pages, which value goes in which
// box, and a live check that answers with a plain reason and a step that exists.
import type { AdapterDescriptor } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { ADAPTERS } from '../../src/adapters/index.js';
import { guideStepId } from '../../src/wizard/guide.js';

/** Adapters that ask for a key but have no provider pages to send anyone to, with the reason. */
const EXEMPT: Readonly<Record<string, string>> = {
  'send_approvals.human_review': 'a token issued by the operator’s own Human Review install',
  'calendar.caldav': 'any CalDAV server; the address and login come from whoever runs it',
  'calendar.ics-feed': 'a private feed address copied from the calendar app in use',
  'channel.imap': 'any mail server; the password comes from that mail provider',
  'channel.phone-sip': 'the carrier presets already say where each value is on that carrier',
  'contacts_sink.gigradar': 'tokens issued by the operator’s own GigRadar install',
  'contacts_sink.rolodex': 'tokens issued by the operator’s own Pantheon',
  'memory.mnemosyne': 'a space key issued by the operator’s own Pantheon',
};

const PLACEHOLDER = 'placeholder-value-0001';

function asksForKey(adapter: AdapterDescriptor<string>): boolean {
  return adapter.wizardSteps.some((step) => step.fields.some((field) => field.kind === 'secret' && field.required));
}

const guided = ADAPTERS.filter((adapter) => adapter.guide !== undefined);

describe('adapter guides (PANT-3360)', () => {
  it('every adapter that asks for a key, and every host, has a guide or a written exemption', () => {
    const missing = ADAPTERS.filter(
      (adapter) =>
        (asksForKey(adapter) || adapter.capability === 'host') &&
        adapter.guide === undefined &&
        EXEMPT[adapter.id] === undefined,
    ).map((adapter) => adapter.id);
    expect(missing).toEqual([]);
  });

  it('names only adapters that exist and still have no guide in the exemptions', () => {
    const ids = new Set<string>(ADAPTERS.map((adapter) => adapter.id));
    for (const id of Object.keys(EXEMPT)) {
      expect(ids.has(id), id).toBe(true);
      expect(ADAPTERS.find((adapter) => adapter.id === id)?.guide, id).toBeUndefined();
    }
  });

  it.each(guided.map((adapter) => [adapter.id, adapter] as const))('%s: cost, steps and pages', (_id, adapter) => {
    const guide = adapter.guide!;
    expect(guide.provider.trim()).not.toBe('');
    expect(guide.cost.trim()).not.toBe('');
    expect(guide.steps.length).toBeGreaterThan(0);
    for (const step of guide.steps) {
      expect(step.text.trim()).not.toBe('');
      if (step.url !== undefined) expect(new URL(step.url).protocol).toBe('https:');
    }
    expect(guide.steps.some((step) => step.url !== undefined)).toBe(true);
  });

  it.each(guided.map((adapter) => [adapter.id, adapter] as const))(
    '%s: values match the guide step',
    (_id, adapter) => {
      const guide = adapter.guide!;
      const stepId = guideStepId(adapter);
      if (guide.step !== undefined) expect(adapter.wizardSteps.map((step) => step.id)).toContain(guide.step);
      const step = adapter.wizardSteps.find((candidate) => candidate.id === stepId);
      expect(step).toBeDefined();
      const fields = new Set(adapter.wizardSteps.flatMap((candidate) => candidate.fields.map((field) => field.name)));
      for (const value of guide.values) {
        // A host's values are typed at the terminal when the quote asks, not in a wizard field.
        if (adapter.capability !== 'host') expect(fields.has(value.field), value.field).toBe(true);
        expect(value.where.trim()).not.toBe('');
        expect(value.looksLike.trim()).not.toBe('');
      }
      const described = new Set(guide.values.map((value) => value.field));
      const asked = step!.fields
        .filter((field) => field.kind === 'secret' && field.required)
        .map((field) => field.name);
      expect(asked.filter((field) => !described.has(field))).toEqual([]);
      const own = new Set(step!.fields.map((field) => field.name));
      for (const field of guide.checkFields ?? []) expect(own.has(field), field).toBe(true);
    },
  );

  // A check that goes through its channel's own client takes no fetch from the guide, so the two tests below
  // would reach the real provider. Each such check has its own offline test over the client's transport:
  // channel.telegram in test/adapters/channel/telegram/token-check.test.ts.
  const OWN_CLIENT = new Set(['channel.telegram']);
  const checked = guided.filter((adapter) => adapter.guide?.check !== undefined && !OWN_CLIENT.has(adapter.id));

  it('every check that uses its own client is still a check, and is the only kind left out', () => {
    const own = guided.filter((adapter) => OWN_CLIENT.has(adapter.id));
    expect(own.map((adapter) => adapter.id).sort()).toEqual([...OWN_CLIENT].sort());
    for (const adapter of own) expect(adapter.guide?.check, adapter.id).toBeTypeOf('function');
  });

  it.each(checked.map((adapter) => [adapter.id, adapter] as const))(
    '%s: a refused key gives a plain reason and a step that exists',
    async (_id, adapter) => {
      const guide = adapter.guide!;
      const values = Object.fromEntries((guide.checkFields ?? []).map((field) => [field, PLACEHOLDER]));
      const refused = async () => new Response(JSON.stringify({ ok: false }), { status: 401 });
      const result = await guide.check!(values, refused);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.reason.trim()).not.toBe('');
      expect(result.redo).toBeGreaterThanOrEqual(1);
      expect(result.redo).toBeLessThanOrEqual(guide.steps.length);
    },
  );

  it.each(checked.map((adapter) => [adapter.id, adapter] as const))(
    '%s: an accepted key passes and goes only to https',
    async (_id, adapter) => {
      const guide = adapter.guide!;
      const values = Object.fromEntries((guide.checkFields ?? []).map((field) => [field, PLACEHOLDER]));
      const urls: string[] = [];
      const accepted = async (input: string | URL | Request) => {
        urls.push(String(input instanceof Request ? input.url : input));
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      };
      expect((await guide.check!(values, accepted)).ok).toBe(true);
      expect(urls.length).toBeGreaterThan(0);
      for (const url of urls) expect(new URL(url).protocol).toBe('https:');
    },
  );
});
