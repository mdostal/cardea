// Your rules (PANT-3530): how calls come through, on one screen. Who always gets through and who never does, what
// is urgent and at what hours, what sellers hear, what partners are asked for, what the receptionist may never say
// or agree to, and how things reach the operator. Each rule is a setting: `settings.set` for the `house_rules`,
// `sellers` and `persona.referral` keys, `settings.rules.set` for the never-say list. A change to a protected one
// (D41) answers with a pending approval, which is approved here by the signed-in person (D110) and changes nothing
// until then. "Never agree to anything on a call" is a hard rule in code and has no control.
//
// At the end, every rule can be tried: a scripted pushy seller, real client, urgent client, recruiter or wrong number
// plays to the receptionist under the rules as stored (`rules.try`). Its replies are model text and are drawn only
// from the envelope's `untrusted` part.
//
// "Learn from my calls" (`rules.learn`) reads notes, a text file or recent calls on this install and suggests rules,
// each with the sentence it came from (both drawn from `untrusted`). "Use this" is the same change as above.

import { type FormEvent, type ReactNode, useCallback, useEffect, useState } from 'react';
import { Link } from 'wouter';
import { type CallResult, type Confirm, OperationError, type PendingApproval } from '../api/client';
import type { OperationOutput, RuleScenario, SettingsView, Untrusted } from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { NoReceptionist, useChosen } from '../app/chosen';
import { useServices } from '../app/services';
import { AtATerminal } from '../components/AtATerminal';
import { Button } from '../components/Button';
import { ConfirmButton } from '../components/ConfirmButton';
import { Failed, Loading } from '../components/Loading';
import { OnThisPage } from '../components/OnThisPage';
import { StatusLine } from '../components/StatusLine';
import { UntrustedText } from '../components/UntrustedText';
import { DEVICES_PATH } from './Devices';

export const RULES_PATH = '/settings/rules';
/** What the setup chat and the end of setup say to reach this screen by voice or by typing. */
export const RULES_ASK = 'Tell me how you want calls to come through';

/**
 * Whether the operator's own words ask for this screen: "tell me how you want calls to come through", "my rules",
 * "who gets through". Matched on the page, on what the operator typed or said; nothing is sent anywhere for it.
 */
export const wantsRules = (words: string): boolean =>
  /\b(?:how\b.*\bcalls?\b.*\bcome\s+through|(?:your|my|the)\s+(?:call\s+)?rules|who\s+(?:always\s+)?gets\s+through)\b/i.test(
    words,
  );

/** The way to this screen, offered when the operator asked for it in their own words. */
export function RulesOffer({ onOpen }: { onOpen?: () => void }) {
  return (
    <p className="rules-offer" role="status">
      <Link href={RULES_PATH} className="btn btn-primary" {...(onOpen ? { onClick: onOpen } : {})}>
        Open Your rules
      </Link>{' '}
      <span className="small muted">Who gets through, what sellers hear and how calls reach you, on one screen.</span>
    </p>
  );
}

/** The callers the operator can try, in the order the screen offers them (`tryit/scenarios.ts`). */
export const RULE_SCENARIO_LABELS: Readonly<Record<RuleScenario, string>> = {
  pushy_seller: 'Pushy seller',
  real_client: 'Real client',
  urgent_client: 'Urgent client',
  recruiter: 'Recruiter',
  wrong_number: 'Wrong number',
};

const OUTCOMES = {
  forwarded: 'It put the caller through.',
  message_taken: 'It took a message.',
  ended: 'It ended the call.',
} as const;

type Value = string | number | boolean;
type Settings = ReadonlyMap<string, Value>;

/** A list as `settings show` writes it: `none`, or the entries joined with `; `. */
const listOf = (value: Value | undefined): string[] =>
  value === undefined || value === 'none' || value === '' ? [] : String(value).split('; ');

type Result =
  | { kind: 'idle' }
  | { kind: 'saved' }
  | { kind: 'pending'; approval: PendingApproval }
  | { kind: 'failed'; message: string };

/** One change: a button with its confirmation, then saved, waiting for approval (approved here) or refused. */
function Change({
  label,
  run,
  changed,
  refused,
  short,
  variant = 'secondary',
  disabled = false,
}: {
  label: string;
  /** The word on the button where the row already says what it is about; `label` stays its full name. */
  short?: string;
  run(confirm: Confirm): Promise<CallResult<unknown>>;
  changed(): void;
  /** Runs when the change was turned down here. */
  refused?(): void;
  variant?: 'primary' | 'secondary' | 'quiet';
  disabled?: boolean;
}) {
  const [result, setResult] = useState<Result>({ kind: 'idle' });
  const go = async (confirm: Confirm) => {
    try {
      const answer = await run(confirm);
      if (answer.kind === 'pending_approval') setResult({ kind: 'pending', approval: answer.approval });
      else {
        setResult({ kind: 'saved' });
        changed();
      }
    } catch (error) {
      setResult({ kind: 'failed', message: error instanceof OperationError ? error.message : 'Not saved; try again.' });
    }
  };
  if (result.kind === 'pending') {
    return (
      <div className="pending-approval" data-approval={result.approval.id}>
        <StatusLine tone="warn">This waits for approval. Nothing changed yet.</StatusLine>
        <ApproveHere
          id={result.approval.id}
          label={label}
          onApproved={() => {
            setResult({ kind: 'saved' });
            changed();
          }}
          {...(refused ? { onRefused: refused } : {})}
        />
      </div>
    );
  }
  return (
    <span className="rule-change">
      <ConfirmButton label={label} short={short} run={go} variant={variant} disabled={disabled} />
      {result.kind === 'saved' ? <StatusLine tone="ok">Saved</StatusLine> : null}
      {result.kind === 'failed' ? <StatusLine tone="bad">{result.message}</StatusLine> : null}
    </span>
  );
}

/** The parts of the page, in order, for the jump links on top. */
const PARTS = [
  ['rules-always', 'Always through'],
  ['rules-never', 'Never through'],
  ['rules-urgent', 'Urgent'],
  ['rules-questions', 'Questions first'],
  ['rules-sellers', 'Sellers'],
  ['rules-partners', 'Partners'],
  ['rules-never-say', 'Never say'],
  ['rules-put-through', 'Where it rings'],
  ['rules-delivery', 'How it reaches you'],
  ['rules-try-title', 'Try them'],
] as const;

/** How many real questions each kind of enquiry answers before a put-through or a booking. */
const QUESTIONS_FIRST = [
  ['house_rules.questions_first_project', 'Somebody with a new project', 'Questions for a new project, 0 to 5'],
  ['house_rules.questions_first_job', 'Somebody about a job', 'Questions about a job, 0 to 5'],
  ['house_rules.questions_first_partner', 'A would-be partner', 'Questions for a partner, 0 to 5'],
  ['house_rules.questions_first_other', 'Anybody else', 'Questions for anybody else, 0 to 5'],
] as const;

type Set = (key: string, value: string, confirm: Confirm) => Promise<CallResult<unknown>>;

/** A yes/no rule, with its words for on and off. */
function Toggle({
  name,
  on,
  words,
  set,
  changed,
}: {
  name: string;
  on: boolean;
  words: { on: string; off: string; turnOn: string; turnOff: string };
  set: Set;
  changed(): void;
}) {
  return (
    <div className="rule rule-line" data-rule={name} data-on={on ? 'yes' : 'no'}>
      <StatusLine still tone={on ? 'ok' : 'info'}>
        {on ? words.on : words.off}
      </StatusLine>
      <Change
        label={on ? words.turnOff : words.turnOn}
        run={(confirm) => set(name, on ? 'false' : 'true', confirm)}
        changed={changed}
      />
    </div>
  );
}

/** A list of entries: each one removed with its own button, a new one typed and added. */
function ListRule({
  name,
  entries,
  empty,
  field,
  add,
  remove,
  changed,
  render = (entry) => entry,
}: {
  name: string;
  entries: readonly string[];
  empty: string;
  field: string;
  add(value: string, confirm: Confirm): Promise<CallResult<unknown>>;
  remove(value: string, confirm: Confirm): Promise<CallResult<unknown>>;
  changed(): void;
  render?(entry: string, index: number): ReactNode;
}) {
  const [draft, setDraft] = useState('');
  const submit = (event: FormEvent) => event.preventDefault();
  return (
    <div className="rule" data-rule={name}>
      {entries.length === 0 ? (
        <p className="small muted">{empty}</p>
      ) : (
        <ul className="rule-list">
          {entries.map((entry, index) => (
            <li key={entry} data-entry={entry}>
              {render(entry, index)}{' '}
              <Change
                label={`Remove ${entry}`}
                short="Remove"
                variant="quiet"
                run={(confirm) => remove(entry, confirm)}
                changed={changed}
              />
            </li>
          ))}
        </ul>
      )}
      <form className="rule-add" onSubmit={submit}>
        <label className="lbl">
          {field}
          <input
            className="field"
            autoComplete="off"
            maxLength={200}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
        </label>
        <Change
          label="Add"
          disabled={draft.trim() === ''}
          run={async (confirm) => {
            const result = await add(draft.trim(), confirm);
            setDraft('');
            return result;
          }}
          changed={changed}
        />
      </form>
    </div>
  );
}

/** A single value typed in place, such as the urgent hours or a referral term. */
function TextRule({
  name,
  value,
  field,
  example,
  set,
  changed,
}: {
  name: string;
  value: Value | undefined;
  field: string;
  /** What one could put here, said while nothing is set. */
  example?: string;
  set: Set;
  changed(): void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = value === undefined ? 'none' : String(value);
  return (
    <div className={draft === null ? 'rule rule-line' : 'rule'} data-rule={name}>
      <p className={shown === 'none' ? 'muted' : undefined}>
        <span className="rule-value" data-value>
          {shown === 'none' ? 'Nothing set yet' : shown}
        </span>
        {shown === 'none' && example ? <span className="rule-example small">For example: {example}</span> : null}
      </p>
      {draft === null ? (
        <Button
          variant="secondary"
          aria-label={`Change ${field}`}
          onClick={() => setDraft(shown === 'none' ? '' : shown)}
        >
          Change
        </Button>
      ) : (
        <div className="setting-edit">
          <label className="lbl">
            {field}
            <input
              className="field"
              autoComplete="off"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
            />
          </label>
          <div className="actions">
            <Button variant="secondary" onClick={() => setDraft(null)}>
              Cancel
            </Button>
            <Change
              label="Save"
              variant="primary"
              run={async (confirm) => {
                const result = await set(name, draft.trim() === '' ? 'none' : draft.trim(), confirm);
                setDraft(null);
                return result;
              }}
              changed={changed}
            />
          </div>
        </div>
      )}
    </div>
  );
}

const DELIVERY = [
  ['now', 'Each one now'],
  ['daily', 'In the daily list'],
  ['above_score', 'Now only above a score'],
] as const;

const PUT_THROUGH = [
  ['phone', 'My phone rings'],
  ['app', 'This app asks me'],
  ['app_then_phone', 'This app asks me first, then my phone rings'],
] as const;

/** One of a few ways: the way in use is ticked. Another pick is only asked for with its own button, so
 * going through the options with the arrow keys changes nothing. */
function Ways({
  name,
  legend,
  ways,
  value,
  set,
  changed,
}: {
  name: string;
  legend: string;
  ways: readonly (readonly [string, string])[];
  value: string;
  set: Set;
  changed(): void;
}) {
  const [picked, setPicked] = useState(value);
  const [saved, setSaved] = useState(false);
  const words = ways.find(([mode]) => mode === picked)?.[1];
  return (
    <div className="rule" data-rule={name} data-value={value}>
      <fieldset>
        <legend className="visually-hidden">{legend}</legend>
        {ways.map(([mode, text]) => (
          <label key={mode} className="opt">
            <input
              type="radio"
              name={name}
              checked={mode === picked}
              onChange={() => {
                setPicked(mode);
                setSaved(false);
              }}
            />
            <span className="opt-text">
              <span>{text}</span>
              {mode === value && picked !== value ? <small>How it is now</small> : null}
            </span>
          </label>
        ))}
      </fieldset>
      {picked !== value && words ? (
        <Change
          key={picked}
          label={`Use "${words}"`}
          variant="primary"
          run={(confirm) => set(name, picked, confirm)}
          changed={() => {
            setSaved(true);
            changed();
          }}
          refused={() => setPicked(value)}
        />
      ) : saved ? (
        <StatusLine tone="ok">Saved</StatusLine>
      ) : null}
    </div>
  );
}

type Tried = { scenario: RuleScenario; data: OperationOutput<'rules.try'>; untrusted: Untrusted };

/** Plays one scripted caller and shows what happened. */
function TryRules({ slug }: { slug: string }) {
  const { client } = useServices();
  const [busy, setBusy] = useState<RuleScenario | null>(null);
  const [tried, setTried] = useState<Tried | null>(null);
  const [error, setError] = useState<string | null>(null);

  const play = (scenario: RuleScenario) => async (confirm: Confirm) => {
    setBusy(scenario);
    setError(null);
    try {
      const result = await client.call('rules.try', { slug, scenario }, { confirm });
      if (result.kind === 'done') setTried({ scenario, data: result.data, untrusted: result.untrusted });
    } catch (failure) {
      setError(
        failure instanceof OperationError ? failure.message : 'The receptionist could not be reached. Try again.',
      );
    } finally {
      setBusy(null);
    }
  };

  const replies = (index: number): { text: string; truncated: boolean }[] => {
    const out: { text: string; truncated: boolean }[] = [];
    for (let at = 0; ; at += 1) {
      const entry = tried?.untrusted[`turns[${index}].replies[${at}]`];
      if (entry === undefined) return out;
      out.push(entry);
    }
  };
  const greeting = tried?.untrusted.opening_line;

  return (
    <section className="card settings-group" aria-labelledby="rules-try-title" data-rules-try>
      <h2 id="rules-try-title">Try your rules</h2>
      <p className="small">
        Pick a caller and read what happens under the rules as they are now. Nothing is remembered or stored. A scripted
        caller has no number, so the always and never lists do not apply to it.
      </p>
      <div className="actions">
        {(Object.keys(RULE_SCENARIO_LABELS) as RuleScenario[]).map((scenario) => (
          <ConfirmButton
            key={scenario}
            variant="secondary"
            label={RULE_SCENARIO_LABELS[scenario]}
            disabled={busy !== null}
            run={play(scenario)}
          />
        ))}
      </div>
      {busy !== null ? (
        <StatusLine tone="info">Calling as the {RULE_SCENARIO_LABELS[busy].toLowerCase()}…</StatusLine>
      ) : null}
      {error !== null ? <StatusLine tone="bad">{error}</StatusLine> : null}
      {tried !== null ? (
        <div className="rules-tried" data-scenario={tried.scenario}>
          <p className="small muted">{tried.data.words}</p>
          <ol className="try-lines" aria-label="What happened">
            {greeting !== undefined ? (
              <li data-kind="receptionist">
                <UntrustedText text={greeting.text} source="assistant" truncated={greeting.truncated} />
              </li>
            ) : null}
            {tried.data.turns.map((turn, index) => (
              // The script is fixed, so a line's place is its identity.
              // biome-ignore lint/suspicious/noArrayIndexKey: a fixed script
              <li key={index} data-kind="turn">
                <span>Caller: {turn.caller}</span>
                {replies(index).map((reply, at) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: replies of one turn, in order
                  <UntrustedText key={at} text={reply.text} source="assistant" truncated={reply.truncated} />
                ))}
              </li>
            ))}
          </ol>
          <StatusLine still tone="info">
            {tried.data.outcome === null
              ? 'The call was still going after the last line.'
              : OUTCOMES[tried.data.outcome]}
          </StatusLine>
        </div>
      ) : null}
    </section>
  );
}

/** What each suggested setting changes, in plain words. */
const LEARNED_WORDS: Record<string, string> = {
  'house_rules.always_through.add': 'Always gets through',
  'house_rules.never_through.add': 'Never gets through',
  'house_rules.urgent_signs.add': 'A sign of an urgent call',
  'house_rules.urgent_hours': 'Urgent hours',
  'answers.never_say': 'Never say',
  'house_rules.prices_from_knowledge': 'Names only your prices',
  'house_rules.ask_one_pager': 'Asks sellers for a one-pager',
  'persona.referral.we_pay': 'We pay for work they bring',
  'persona.referral.they_pay': 'They pay for work we bring',
  'house_rules.partner_direction': 'Asks partners which way the work goes',
  'house_rules.delivery': 'How things reach you',
  'house_rules.delivery_score': 'Lowest score sent at once',
};

type Learned = { data: OperationOutput<'rules.learn'>; untrusted: Untrusted };

/** Learn from my calls: reads a file or recent calls on this install and suggests rules; each yes is a change. */
function LearnRules({ slug, set, changed }: { slug: string; set: Set; changed(): void }) {
  const { client } = useServices();
  const [text, setText] = useState('');
  const [calls, setCalls] = useState(0);
  const [learned, setLearned] = useState<Learned | null>(null);
  const [error, setError] = useState<string | null>(null);

  const readFile = (file: File | undefined) => {
    if (file === undefined) return;
    void file.text().then(setText, () => setError('That file could not be read as text.'));
  };
  const learn = async (confirm: Confirm) => {
    setError(null);
    try {
      const input = { slug, calls, ...(text.trim() === '' ? {} : { text }) };
      const result = await client.call('rules.learn', input, { confirm });
      if (result.kind === 'done') setLearned({ data: result.data, untrusted: result.untrusted });
    } catch (failure) {
      setError(failure instanceof OperationError ? failure.message : 'Nothing could be read. Try again.');
    }
  };

  return (
    <section className="card settings-group" aria-labelledby="rules-learn-title" data-rules-learn>
      <h2 id="rules-learn-title">Learn from my calls</h2>
      <p className="small">
        Bring notes or a transcript, or read your recent calls (their Circleback notes and your own lines). They are
        read here, on this install, for sentences that state a rule. Nothing changes until you say yes to a suggestion.
      </p>
      <label className="lbl">
        Notes or a transcript
        <textarea
          className="field"
          rows={4}
          maxLength={200000}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <label className="lbl">
        Or a text file
        <input type="file" accept=".txt,.md,.vtt,.srt,text/*" onChange={(event) => readFile(event.target.files?.[0])} />
      </label>
      <label className="lbl">
        Recent calls to read (0 to 50)
        <input
          className="field"
          type="number"
          min={0}
          max={50}
          value={calls}
          onChange={(event) => setCalls(Math.max(0, Math.min(50, Number(event.target.value) || 0)))}
        />
      </label>
      <div className="actions">
        <ConfirmButton label="Suggest rules" disabled={text.trim() === '' && calls === 0} run={learn} />
      </div>
      {error !== null ? <StatusLine tone="bad">{error}</StatusLine> : null}
      {learned !== null ? (
        learned.data.suggestions.length === 0 ? (
          <p className="small muted">
            No rules found{learned.data.calls_read > 0 ? ` in ${learned.data.calls_read} calls` : ''}.
          </p>
        ) : (
          <ul className="rule-list" aria-label="Suggested rules">
            {learned.data.suggestions.map((suggestion, index) => {
              const value = learned.untrusted[`suggestions[${index}].value`];
              const sentence = learned.untrusted[`suggestions[${index}].sentence`];
              if (value === undefined || sentence === undefined) return null;
              return (
                // A suggestion's place in the answer is its identity.
                // biome-ignore lint/suspicious/noArrayIndexKey: suggestions of one answer, in order
                <li key={index} data-suggestion={suggestion.key}>
                  <strong>{LEARNED_WORDS[suggestion.key] ?? suggestion.key}:</strong>{' '}
                  <UntrustedText text={value.text} source="operator" truncated={value.truncated} />
                  <blockquote className="small">
                    <UntrustedText text={sentence.text} source="operator" truncated={sentence.truncated} />
                  </blockquote>
                  <p className="small muted">From {suggestion.source}</p>
                  <Change
                    label="Use this"
                    run={(confirm) =>
                      suggestion.via === 'settings.rules.set'
                        ? client.call(
                            'settings.rules.set',
                            { slug, block: 'answers', never_say_add: value.text },
                            { confirm },
                          )
                        : set(suggestion.key, value.text, confirm)
                    }
                    changed={changed}
                  />
                </li>
              );
            })}
          </ul>
        )
      ) : null}
    </section>
  );
}

type Loaded =
  | { kind: 'loading' }
  | { kind: 'failed' }
  | { kind: 'ready'; settings: Settings; neverSay: { text: string; truncated: boolean }[] | null };

function RulesOf({ slug }: { slug: string }) {
  const { client } = useServices();
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });

  const load = useCallback(async () => {
    const shown = await client.call('settings.show', { slug });
    if (shown.kind !== 'done') return;
    const settings = new Map((shown.data as SettingsView).settings.map(({ setting, value }) => [setting, value]));
    // The never-say list needs `read_sensitive`; without it the section says where to change it instead.
    const neverSay = await client.call('settings.rules.show', { slug }).then(
      (result) => {
        if (result.kind !== 'done') return null;
        const out: { text: string; truncated: boolean }[] = [];
        for (let at = 0; ; at += 1) {
          const entry = result.untrusted[`answers.never_say[${at}]`];
          if (entry === undefined) return out;
          out.push(entry);
        }
      },
      () => null,
    );
    setLoaded({ kind: 'ready', settings, neverSay });
  }, [client, slug]);

  useEffect(() => {
    setLoaded({ kind: 'loading' });
    load().catch(() => setLoaded({ kind: 'failed' }));
  }, [load]);

  const reload = () => void load().catch(() => {});

  if (loaded.kind === 'loading') return <Loading what="your rules" lines={6} />;
  if (loaded.kind === 'failed') {
    const retry = () => {
      setLoaded({ kind: 'loading' });
      load().catch(() => setLoaded({ kind: 'failed' }));
    };
    return <Failed retry={retry}>Your rules could not be read.</Failed>;
  }

  const { settings, neverSay } = loaded;
  const set: Set = (key, value, confirm) => client.call('settings.set', { slug, key, value }, { confirm });
  const flag = (key: string) => String(settings.get(key)) === 'true';
  const listRule = (key: string) => ({
    entries: listOf(settings.get(key)),
    add: (value: string, confirm: Confirm) => set(`${key}.add`, value, confirm),
    remove: (value: string, confirm: Confirm) => set(`${key}.remove`, value, confirm),
    changed: reload,
  });
  const putThrough = String(settings.get('handover.ring') ?? 'phone');
  const delivery = String(settings.get('house_rules.delivery') ?? 'now');

  return (
    <>
      <OnThisPage parts={PARTS} />
      <section className="card settings-group" aria-labelledby="rules-always" data-rules="always">
        <h2 id="rules-always">Who always gets through</h2>
        <p className="small">
          Put through straight away, without the screening questions, when the line vouches for the number. Adding
          someone waits for your approval.
        </p>
        <ListRule
          name="house_rules.always_through"
          empty="Nobody yet. A good first one: your biggest client, or family."
          field="Phone number (like +13035550199) or email address"
          {...listRule('house_rules.always_through')}
        />
      </section>

      <section className="card settings-group" aria-labelledby="rules-never" data-rules="never">
        <h2 id="rules-never">Who never gets through</h2>
        <p className="small">They can only leave a message: no forward, no booking.</p>
        <ListRule
          name="house_rules.never_through"
          empty="Nobody yet. Add a number once somebody keeps calling."
          field="Phone number or email address to block"
          {...listRule('house_rules.never_through')}
        />
      </section>

      <section className="card settings-group" aria-labelledby="rules-urgent" data-rules="urgent">
        <h2 id="rules-urgent">What is urgent, and when</h2>
        <p className="small">
          Inside these hours an urgent caller is put through at once. Outside them, it takes a message marked urgent.
        </p>
        <ListRule
          name="house_rules.urgent_signs"
          empty="No signs: nobody counts as urgent."
          field="A sign of an urgent call"
          {...listRule('house_rules.urgent_signs')}
        />
        <h3>Urgent hours</h3>
        <TextRule
          name="house_rules.urgent_hours"
          value={settings.get('house_rules.urgent_hours')}
          field="Urgent hours, like 08:00-20:00"
          set={set}
          changed={reload}
        />
      </section>

      <section className="card settings-group" aria-labelledby="rules-questions" data-rules="questions">
        <h2 id="rules-questions">What it asks before it puts somebody through</h2>
        <p className="small">
          How many real questions about what they need are answered before a put-through or a booking. A name, a company
          or a number does not count. 0 means it does not wait. Urgent callers, people who always get through, and
          anybody who asks again or would rather not answer are never held up.
        </p>
        {QUESTIONS_FIRST.map(([key, who, field]) => (
          <div key={key}>
            <h3>{who}</h3>
            <TextRule name={key} value={settings.get(key)} field={field} set={set} changed={reload} />
          </div>
        ))}
      </section>

      <section className="card settings-group" aria-labelledby="rules-sellers" data-rules="sellers">
        <h2 id="rules-sellers">What sellers hear</h2>
        <h3>What it says to a seller</h3>
        <TextRule
          name="sellers.standing_offer"
          example="“We are not buying at the moment. Send one page and we will read it.”"
          value={settings.get('sellers.standing_offer')}
          field="What sellers hear"
          set={set}
          changed={reload}
        />
        <Toggle
          name="house_rules.ask_one_pager"
          on={flag('house_rules.ask_one_pager')}
          words={{
            on: 'It asks a seller for a one-page summary by email.',
            off: 'It does not ask sellers for a one-page summary.',
            turnOn: 'Ask sellers for a one-pager',
            turnOff: 'Stop asking for a one-pager',
          }}
          set={set}
          changed={reload}
        />
        <Toggle
          name="house_rules.one_pager_auto_send"
          on={flag('house_rules.one_pager_auto_send')}
          words={{
            on: 'The email asking for the one-pager goes by itself.',
            off: 'The email asking for the one-pager waits for your yes.',
            turnOn: 'Send it by itself',
            turnOff: 'Wait for my yes',
          }}
          set={set}
          changed={reload}
        />
      </section>

      <section className="card settings-group" aria-labelledby="rules-partners" data-rules="partners">
        <h2 id="rules-partners">What partners are asked for</h2>
        <Toggle
          name="house_rules.partner_direction"
          on={flag('house_rules.partner_direction')}
          words={{
            on: 'It asks a partner which way the work goes before any terms.',
            off: 'It does not ask partners which way the work goes.',
            turnOn: 'Ask which way it goes',
            turnOff: 'Stop asking',
          }}
          set={set}
          changed={reload}
        />
        <h3>When they bring work to us, we pay</h3>
        <TextRule
          name="persona.referral.we_pay"
          example="10% of the first invoice"
          value={settings.get('persona.referral.we_pay')}
          field="What we pay for work they bring"
          set={set}
          changed={reload}
        />
        <h3>When we bring work to them, they pay</h3>
        <TextRule
          name="persona.referral.they_pay"
          example="10% of what the client pays them in the first year"
          value={settings.get('persona.referral.they_pay')}
          field="What they pay for work we bring"
          set={set}
          changed={reload}
        />
      </section>

      <section className="card settings-group" aria-labelledby="rules-never-say" data-rules="never-say">
        <h2 id="rules-never-say">What it may never say or agree to</h2>
        <StatusLine still tone="ok">
          It never agrees to an offer, a price, a trial or terms on a call. This is built in and cannot be turned off.
        </StatusLine>
        <Toggle
          name="house_rules.prices_from_knowledge"
          on={flag('house_rules.prices_from_knowledge')}
          words={{
            on: 'It names only the prices you gave it.',
            off: 'It may name prices you did not give it.',
            turnOn: 'Only my prices',
            turnOff: 'Allow other prices',
          }}
          set={set}
          changed={reload}
        />
        <h3>Never say</h3>
        {neverSay === null ? (
          <>
            <p className="small muted">This list needs a session that may read the answer rules.</p>
            <AtATerminal command={`cardea settings rules set ${slug} answers --never_say_add "<phrase>"`} />
          </>
        ) : (
          <ListRule
            name="answers.never_say"
            entries={neverSay.map((entry) => entry.text)}
            empty="No phrases yet. For example: a client’s name, or a price you no longer offer."
            field="A phrase it must never say"
            add={(phrase, confirm) =>
              client.call('settings.rules.set', { slug, block: 'answers', never_say_add: phrase }, { confirm })
            }
            remove={(phrase, confirm) =>
              client.call('settings.rules.set', { slug, block: 'answers', never_say_remove: phrase }, { confirm })
            }
            changed={reload}
            render={(entry, index) => (
              <UntrustedText text={entry} source="operator" truncated={neverSay[index]?.truncated ?? false} />
            )}
          />
        )}
      </section>

      <section className="card settings-group" aria-labelledby="rules-put-through" data-rules="put-through">
        <h2 id="rules-put-through">Where a caller is put through</h2>
        <p className="small">
          When somebody should speak to you. On your phone you press 1 to take the call. If you do not take it, the
          caller can leave a message, or pick a time when booking is on.{' '}
          <Link href="/settings/put-through">Choose who gets through and which phones ring</Link>
        </p>
        <Ways
          name="handover.ring"
          legend="Where a caller is put through"
          ways={PUT_THROUGH}
          value={putThrough}
          set={set}
          changed={reload}
        />
        {putThrough === 'phone' ? null : (
          <>
            <p className="small">
              This app asks you on every browser or phone that has notifications on under{' '}
              <Link href={DEVICES_PATH}>Devices</Link>. You have {String(settings.get('handover.wait_seconds') ?? 20)}{' '}
              seconds to take the call. With no such device, or when Google, xAI or LiveKit runs the voice of the call,
              your phone rings straight away.
            </p>
            {settings.get('push.handover') === false ? (
              <div className="rule rule-line" data-rule="push.handover">
                <StatusLine still tone="warn">
                  Notifications about callers who ask for you are off, so your phone rings.
                </StatusLine>
                <Change
                  label="Turn them on"
                  run={(confirm) => set('push.handover', 'true', confirm)}
                  changed={reload}
                />
              </div>
            ) : null}
          </>
        )}
      </section>

      <section className="card settings-group" aria-labelledby="rules-delivery" data-rules="delivery">
        <h2 id="rules-delivery">How things reach you</h2>
        <p className="small">
          A message or a booking. Handovers, approvals and urgent messages always reach you at once.
        </p>
        <Ways
          name="house_rules.delivery"
          legend="How things reach you"
          ways={DELIVERY}
          value={delivery}
          set={set}
          changed={reload}
        />
        {delivery === 'above_score' ? (
          <>
            <h3>Score, 0 to 100</h3>
            <TextRule
              name="house_rules.delivery_score"
              value={settings.get('house_rules.delivery_score')}
              field="Lowest score sent at once"
              set={set}
              changed={reload}
            />
          </>
        ) : null}
      </section>

      <LearnRules slug={slug} set={set} changed={reload} />

      <TryRules slug={slug} />
    </>
  );
}

export function YourRules() {
  const chosen = useChosen();
  const { slug } = chosen;
  return (
    <section aria-labelledby="screen-title" className="settings-screen your-rules">
      <h1 id="screen-title">Your rules</h1>
      <p>
        How calls come through: who gets through, what is urgent, what sellers and partners hear, and how things reach
        you.
      </p>
      <p className="small">
        <Link href="/settings">Back to Settings</Link>
      </p>
      {slug ? <RulesOf key={slug} slug={slug} /> : <NoReceptionist chosen={chosen} />}
    </section>
  );
}
