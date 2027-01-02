// PANT-3530: "Your rules" is one screen. It shows the house rules from `settings.show`, the never-say list from the
// untrusted part of `settings.rules.show`, sends each change through `settings.set` (a protected one waits for
// approval), and tries a scripted caller with `rules.try`, drawing the replies only from the untrusted part.
// Placeholder values only.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Route } from 'wouter';
import { Settings } from '../../src/screens/Settings';
import { RULES_PATH, wantsRules } from '../../src/screens/YourRules';
import { fakeServices } from '../support/render';
import { renderScreen, SLUG } from '../support/screens';
import { clientOver, ok, pending, type Reply } from '../support/wizard';

const SETTINGS: Record<string, string | number | boolean> = {
  'house_rules.always_through': 'none',
  'house_rules.never_through': '+13035550111',
  'house_rules.urgent_signs': 'system down; outage',
  'house_rules.urgent_hours': '08:00-20:00',
  'house_rules.questions_first_project': 2,
  'sellers.standing_offer': 'Send a one-pager to the address on the site.',
  'house_rules.ask_one_pager': true,
  'house_rules.one_pager_auto_send': false,
  'house_rules.partner_direction': true,
  'house_rules.prices_from_knowledge': true,
  'house_rules.delivery': 'daily',
};

const shown = (settings: Record<string, string | number | boolean>): Reply =>
  ok({
    receptionist: SLUG,
    revision: 1,
    knowledge_entries: [],
    settings: Object.entries(settings).map(([setting, value]) => ({ setting, value })),
    adapters: [],
  });

const untrustedOf = (data: unknown, untrusted: Record<string, string>, source: string): Reply => ({
  status: 200,
  body: {
    data,
    untrusted: Object.fromEntries(
      Object.entries(untrusted).map(([path, text]) => [path, { text, source, truncated: false }]),
    ),
  },
});

function renderRules(handlers: Parameters<typeof clientOver>[0]) {
  const { client, seen } = clientOver(handlers);
  const rendered = renderScreen(
    <Route path="/settings/:page?/:capability?">
      <Settings />
    </Route>,
    { services: fakeServices({ client }), path: RULES_PATH },
  );
  const section = (name: string) => rendered.container.querySelector(`[data-rules="${name}"]`) as HTMLElement;
  return { ...rendered, seen, section };
}

describe('PANT-3530 Your rules screen', () => {
  it('shows every rule on one screen, each from its setting', async () => {
    const { section } = renderRules({
      'settings.show': () => shown(SETTINGS),
      'settings.rules.show': () =>
        untrustedOf({ answers: { never_say: ['x'] } }, { 'answers.never_say[0]': 'we guarantee results' }, 'operator'),
    });
    await waitFor(() => expect(section('always')).toBeTruthy());
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Your rules');
    expect(['always', 'never', 'urgent', 'sellers', 'partners', 'never-say', 'delivery'].map(section)).not.toContain(
      null,
    );
    expect(section('always').textContent).toContain('Nobody yet.');
    expect(section('never').querySelector('[data-entry="+13035550111"]')).toBeTruthy();
    expect(section('urgent').querySelector('[data-entry="outage"]')).toBeTruthy();
    expect(section('urgent').textContent).toContain('08:00-20:00');
    expect(section('sellers').textContent).toContain('It asks a seller for a one-page summary by email.');
    expect(section('sellers').textContent).toContain('waits for your yes');
    expect(section('partners').textContent).toContain('which way the work goes');
    // The hard rule has no control; the never-say list is drawn from the untrusted part only.
    expect(section('never-say').textContent).toContain('cannot be turned off');
    expect(section('never-say').querySelector('[data-entry="we guarantee results"]')).toBeTruthy();
    expect(section('never-say').querySelector('[data-entry="x"]')).toBeNull();
    expect(section('delivery').querySelector('[data-rule="house_rules.delivery"]')?.getAttribute('data-value')).toBe(
      'daily',
    );
  });

  it('says the terminal command when the never-say list cannot be read here', async () => {
    const { section } = renderRules({
      'settings.show': () => shown(SETTINGS),
      'settings.rules.show': () => ({ status: 403, body: { error: { code: 'forbidden', message: 'no' } } }),
    });
    await waitFor(() => expect(section('never-say')).toBeTruthy());
    expect(section('never-say').textContent).toContain(`cardea settings rules set ${SLUG} answers`);
  });

  it('adds someone who always gets through, which waits for approval', async () => {
    const user = userEvent.setup();
    const { section, seen } = renderRules({
      'settings.show': () => shown(SETTINGS),
      'settings.rules.show': () => untrustedOf({ answers: { never_say: [] } }, {}, 'operator'),
      'settings.set': () => pending('ap-0007'),
    });
    await waitFor(() => expect(section('always')).toBeTruthy());
    const always = within(section('always'));
    await user.type(always.getByLabelText(/Phone number/), '+13035550199');
    await user.click(always.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(section('always').querySelector('[data-approval="ap-0007"]')).toBeTruthy());
    expect(section('always').textContent).toContain('Nothing changed yet.');
    expect(seen.find((request) => request.name === 'settings.set')?.body).toEqual({
      slug: SLUG,
      key: 'house_rules.always_through.add',
      value: '+13035550199',
    });
  });

  it('switches delivery to above a score and asks for the score', async () => {
    const user = userEvent.setup();
    const values = { ...SETTINGS };
    const { section, seen } = renderRules({
      'settings.show': () => shown(values),
      'settings.rules.show': () => untrustedOf({ answers: { never_say: [] } }, {}, 'operator'),
      'settings.set': (body) => {
        values[String(body.key)] = String(body.value);
        return ok({ receptionist: SLUG, setting: body.key, changed: true, revision: 2, next: null });
      },
    });
    await waitFor(() => expect(section('delivery')).toBeTruthy());
    const option = (name: RegExp) => within(section('delivery')).getByRole('radio', { name }) as HTMLInputElement;
    // The way in use is ticked; a pick changes nothing before it is asked for.
    expect(option(/In the daily list/).checked).toBe(true);
    await user.click(option(/Now only above a score/));
    expect(seen.some((request) => request.name === 'settings.set')).toBe(false);
    await user.click(within(section('delivery')).getByRole('button', { name: 'Use "Now only above a score"' }));
    await waitFor(() =>
      expect(section('delivery').querySelector('[data-rule="house_rules.delivery_score"]')).toBeTruthy(),
    );
    expect(seen.find((request) => request.name === 'settings.set')?.body).toMatchObject({
      key: 'house_rules.delivery',
      value: 'above_score',
    });
  });

  it('chooses where a caller is put through, the phone unless it was chosen otherwise (PANT-3653)', async () => {
    const user = userEvent.setup();
    const values: typeof SETTINGS = { ...SETTINGS, 'handover.ring': 'phone', 'handover.wait_seconds': 20 };
    const { section, seen } = renderRules({
      'settings.show': () => shown(values),
      'settings.rules.show': () => untrustedOf({ answers: { never_say: [] } }, {}, 'operator'),
      'settings.set': (body) => {
        values[String(body.key)] = body.value === 'true' ? true : String(body.value);
        return ok({ receptionist: SLUG, setting: body.key, changed: true, revision: 2, next: null });
      },
    });
    await waitFor(() => expect(section('put-through')).toBeTruthy());
    const part = () => within(section('put-through'));
    expect((part().getByRole('radio', { name: 'My phone rings' }) as HTMLInputElement).checked).toBe(true);
    expect(section('put-through').textContent).not.toContain('seconds to take the call');
    values['push.handover'] = false;
    await user.click(part().getByRole('radio', { name: 'This app asks me first, then my phone rings' }));
    await user.click(part().getByRole('button', { name: 'Use "This app asks me first, then my phone rings"' }));
    await waitFor(() => expect(section('put-through').textContent).toContain('You have 20 seconds to take the call.'));
    expect(seen.find((request) => request.name === 'settings.set')?.body).toEqual({
      slug: SLUG,
      key: 'handover.ring',
      value: 'app_then_phone',
    });
    // The notifications the choice needs were switched off: said here, and switched on here.
    expect(section('put-through').textContent).toContain('are off, so your phone rings');
    await user.click(part().getByRole('button', { name: 'Turn them on' }));
    await waitFor(() => expect(section('put-through').textContent).not.toContain('are off, so your phone rings'));
    expect(values['push.handover']).toBe(true);
    expect(section('put-through').textContent).not.toContain('\u2014');
  });

  it('tries a scripted caller and shows the replies from the untrusted part only', async () => {
    const user = userEvent.setup();
    const { container, seen } = renderRules({
      'settings.show': () => shown(SETTINGS),
      'settings.rules.show': () => untrustedOf({ answers: { never_say: [] } }, {}, 'operator'),
      'rules.try': () =>
        untrustedOf(
          {
            scenario: 'pushy_seller',
            words: 'A pushy seller: wants the owner now and pushes for a yes on the call.',
            opening_line: 'data copy',
            turns: [{ caller: 'I need the owner on the line right now.', replies: ['data copy'] }],
            outcome: 'message_taken',
          },
          {
            opening_line: 'Hello, front desk.',
            'turns[0].replies[0]': 'I cannot agree to anything on a call.',
          },
          'assistant',
        ),
    });
    await waitFor(() => expect(container.querySelector('[data-rules-try]')).toBeTruthy());
    await user.click(screen.getByRole('button', { name: 'Pushy seller' }));
    await waitFor(() => expect(container.querySelector('[data-scenario="pushy_seller"]')).toBeTruthy());
    const tried = container.querySelector('[data-scenario="pushy_seller"]') as HTMLElement;
    expect(tried.textContent).toContain('Hello, front desk.');
    expect(tried.textContent).toContain('Caller: I need the owner on the line right now.');
    expect(tried.textContent).toContain('I cannot agree to anything on a call.');
    expect(tried.textContent).not.toContain('data copy');
    expect(tried.textContent).toContain('It took a message.');
    expect(seen.find((request) => request.name === 'rules.try')?.body).toEqual({
      slug: SLUG,
      scenario: 'pushy_seller',
    });
  });

  it('suggests rules from pasted notes, each with its sentence, and applies one only on a yes', async () => {
    const user = userEvent.setup();
    const { container, seen } = renderRules({
      'settings.show': () => shown(SETTINGS),
      'settings.rules.show': () => untrustedOf({ answers: { never_say: [] } }, {}, 'operator'),
      'rules.learn': () =>
        untrustedOf(
          {
            suggestions: [
              { key: 'house_rules.urgent_signs.add', via: 'settings.set', value: 'x', sentence: 'x', source: 'file' },
              { key: 'answers.never_say', via: 'settings.rules.set', value: 'x', sentence: 'x', source: 'file' },
            ],
            calls_read: 0,
          },
          {
            'suggestions[0].value': 'server outage',
            'suggestions[0].sentence': 'A server outage is urgent.',
            'suggestions[1].value': 'delivery date',
            'suggestions[1].sentence': 'Never promise a delivery date.',
          },
          'operator',
        ),
      'settings.set': () => pending('ap-0008'),
    });
    await waitFor(() => expect(container.querySelector('[data-rules-learn]')).toBeTruthy());
    const learn = within(container.querySelector('[data-rules-learn]') as HTMLElement);
    await user.type(learn.getByLabelText('Notes or a transcript'), 'A server outage is urgent.');
    await user.click(learn.getByRole('button', { name: 'Suggest rules' }));
    await waitFor(() => expect(container.querySelector('[data-suggestion="answers.never_say"]')).toBeTruthy());
    const urgent = container.querySelector('[data-suggestion="house_rules.urgent_signs.add"]') as HTMLElement;
    expect(urgent.textContent).toContain('server outage');
    expect(urgent.textContent).toContain('A server outage is urgent.');
    expect(seen.some((request) => request.name === 'settings.set')).toBe(false);
    expect(seen.find((request) => request.name === 'rules.learn')?.body).toEqual({
      slug: SLUG,
      calls: 0,
      text: 'A server outage is urgent.',
    });
    await user.click(within(urgent).getByRole('button', { name: 'Use this' }));
    await waitFor(() => expect(urgent.querySelector('[data-approval="ap-0008"]')).toBeTruthy());
    expect(seen.find((request) => request.name === 'settings.set')?.body).toEqual({
      slug: SLUG,
      key: 'house_rules.urgent_signs.add',
      value: 'server outage',
    });
  });

  it('knows the operator asking for it in their own words', () => {
    expect(wantsRules('Tell me how you want calls to come through')).toBe(true);
    expect(wantsRules('how should my calls come through?')).toBe(true);
    expect(wantsRules('show me my rules')).toBe(true);
    expect(wantsRules('who gets through')).toBe(true);
    expect(wantsRules('we sell shoes and take calls all day')).toBe(false);
  });
});
