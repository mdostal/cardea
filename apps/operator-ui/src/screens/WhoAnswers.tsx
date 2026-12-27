// "Who answers the phone" on How it runs (PANT-3646): Cardea, recommended and chosen by default, or a phone agent at
// another company such as Retell. Each choice says what is better, what is worse, what a minute costs and who receives
// the audio; a phone agent's price and words come from its adapter through `phone_agent.options`, never from this page.
// Choosing one, putting it on a number and going back are approval-required (D41): the page asks, and a signed-in
// person approves each one right here (D110). The key goes in the adapter's own key box; the page never reads it.
import { useCallback, useEffect, useId, useState } from 'react';
import { type Confirm, OperationError, type PendingApproval } from '../api/client';
import type { PhoneAgentOptions, PhoneAgentShown, SettingChange } from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { useServices } from '../app/services';
import { ConfirmButton } from '../components/ConfirmButton';
import { StatusLine } from '../components/StatusLine';
import { AdapterKeyForm } from '../setup/AdapterKeyForm';
import { WAITING } from '../wizard/Review';

export const WHO_ANSWERS_TITLE = 'Who answers the phone';
export const CARDEA = 'cardea';
export const ASK_TO_SWITCH = 'Ask to switch';
export const ASK_TO_PUBLISH = 'Ask to put it on the number';
export const GO_BACK = 'Go back to Cardea';
export const TRY_IT_ON = 'Try it on';

/** The three things to know before a phone agent at another company takes calls. */
export const BEFORE_PUBLISHING = (company: string): readonly string[] => [
  `The agent at ${company} only gets your public facts: no contacts, no memory, nothing private.`,
  `Cardea’s safety check cannot step in while ${company} runs the call. Cardea reads the call only after it ends.`,
  `${company} records every call and keeps its own copy.`,
];

/** "10.5 cents a minute", from the adapter's figure. */
export const perMinute = (cents: number) => `About ${cents} cents a minute`;

/** What was removed at the company, in words, after going back to Cardea. */
export function removedWords(removed: NonNullable<SettingChange['removed']>, company: string): string {
  const parts = [
    removed.detached && removed.number ? `taken off ${removed.number}` : null,
    removed.deleted ? `deleted at ${company}` : null,
  ].filter((part): part is string => part !== null);
  if (parts.length === 0) return `Cardea answers again. Nothing could be removed at ${company}; see below.`;
  return `Cardea answers again. The agent ${removed.agent_id} was ${parts.join(' and ')}.`;
}

/** The company in an adapter's title: "Phone agent run by Retell AI" is "Retell AI". */
export const companyOf = (title: string | undefined) =>
  title?.match(/\bby\s+(.+)$/)?.[1] ?? title ?? 'the other company';

type Asked =
  | { kind: 'idle' }
  | { kind: 'pending'; approval: PendingApproval; what: 'switch' | 'publish' | 'back' }
  | { kind: 'done'; message: string }
  | { kind: 'failed'; message: string };

const words = (error: unknown) => (error instanceof OperationError ? error.message : 'That did not work. Try again.');

function useWhoAnswers(slug: string) {
  const { client } = useServices();
  const [options, setOptions] = useState<PhoneAgentOptions | null>(null);
  const [shown, setShown] = useState<PhoneAgentShown | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const [read, published] = await Promise.all([
        client.call('phone_agent.options', { slug }),
        client.call('phone_agent.show', { slug }),
      ]);
      if (read.kind === 'done') setOptions(read.data);
      if (published.kind === 'done') setShown(published.data);
      setProblem(null);
    } catch (error) {
      setProblem(words(error));
    }
  }, [client, slug]);
  useEffect(() => {
    void load();
  }, [load]);
  return { options, shown, problem, reload: () => void load() };
}

function Facts({
  id,
  better,
  worse,
  cost,
  audio,
}: {
  id: string;
  better: string;
  worse: string;
  cost: string;
  audio: string;
}) {
  return (
    <span className="small muted answer-facts" id={id}>
      {' '}
      Better: {better} Worse: {worse} Cost: {cost}. Who hears the calls: {audio}
    </span>
  );
}

export function WhoAnswers({ slug }: { slug: string }) {
  const { client } = useServices();
  const { options, shown, problem, reload } = useWhoAnswers(slug);
  const [pick, setPick] = useState<string | null>(null);
  const [voice, setVoice] = useState('');
  const [number, setNumber] = useState('');
  const [asked, setAsked] = useState<Asked>({ kind: 'idle' });
  const [back, setBack] = useState<SettingChange | null>(null);
  const name = useId();

  const now = options?.adapter ?? CARDEA;
  const chosen = pick ?? now;
  const offer = options?.offers.find((one) => one.adapter === now);
  const company = companyOf(offer?.title);

  // The voice and number in use, or the first free ones, once the lists are read.
  useEffect(() => {
    if (!options) return;
    setVoice(options.voice ?? options.voices[0]?.id ?? '');
    setNumber(options.number ?? options.numbers.find((one) => !one.taken)?.number ?? '');
  }, [options]);

  if (problem && !options) return <StatusLine tone="warn">{problem}</StatusLine>;
  if (!options) return <p className="muted">Looking up who answers…</p>;

  const ask = async (what: 'switch' | 'publish' | 'back', confirm: Confirm) => {
    setAsked({ kind: 'idle' });
    setBack(null);
    try {
      const result =
        what === 'publish'
          ? await client.call(
              'phone_agent.publish',
              { slug, ...(voice ? { voice } : {}), ...(number ? { number } : {}) },
              { confirm },
            )
          : await client.call(
              'settings.adapter',
              { slug, capability: 'phone_agent', adapter: what === 'back' || chosen === CARDEA ? 'none' : chosen },
              { confirm },
            );
      if (result.kind === 'pending_approval') setAsked({ kind: 'pending', approval: result.approval, what });
      else reload();
    } catch (error) {
      setAsked({ kind: 'failed', message: words(error) });
    }
  };

  const approved = (what: 'switch' | 'publish' | 'back') => (data: unknown) => {
    if (what === 'back') {
      setBack(data as SettingChange);
      setAsked({ kind: 'idle' });
    } else
      setAsked({
        kind: 'done',
        message:
          what === 'publish'
            ? 'Approved. The agent is on the number now.'
            : 'Approved. Give the key, then choose a voice and a number.',
      });
    setPick(null);
    reload();
  };

  const published = shown?.published ?? null;
  const ready = options.voices.length > 0 && options.numbers.length > 0;
  const backFrom = companyOf(options.offers.find((one) => one.adapter === back?.removed?.adapter)?.title);

  return (
    <section className="card who-answers" aria-labelledby="piece-answers" data-now={now}>
      <h2 id="piece-answers">{WHO_ANSWERS_TITLE}</h2>
      <p>Whoever answers, Cardea keeps the call, the notes and what happens next.</p>
      <fieldset className="choices">
        <legend className="visually-hidden">{WHO_ANSWERS_TITLE}</legend>
        <label className="choice">
          <input
            type="radio"
            name={name}
            value={CARDEA}
            checked={chosen === CARDEA}
            onChange={() => setPick(CARDEA)}
            aria-labelledby={`${name}-cardea`}
            aria-describedby={`${name}-cardea-facts`}
          />
          <span>
            <span id={`${name}-cardea`}>
              <strong>Cardea</strong> (recommended)
            </span>
            {now === CARDEA ? (
              <>
                {' '}
                <span className="badge ok">In use</span>
              </>
            ) : null}
            <Facts
              id={`${name}-cardea-facts`}
              better="Your facts, rules and memory decide every answer, and each reply is checked before the caller hears it."
              worse="It takes a moment longer to answer."
              cost={
                options.cardea.cost?.replace(/\.$/, '') ?? 'each company you choose below bills its own part per call'
              }
              audio="the companies you choose below for the voice and the model."
            />
          </span>
        </label>
        {options.offers.map((one) => (
          <label className="choice" key={one.adapter}>
            <input
              type="radio"
              name={name}
              value={one.adapter}
              checked={chosen === one.adapter}
              onChange={() => setPick(one.adapter)}
              aria-labelledby={`${name}-${one.adapter}`}
              aria-describedby={`${name}-${one.adapter}-facts`}
            />
            <span>
              <strong id={`${name}-${one.adapter}`}>{one.title}</strong>
              {now === one.adapter ? (
                <>
                  {' '}
                  <span className="badge ok">In use</span>
                </>
              ) : null}
              <Facts
                id={`${name}-${one.adapter}-facts`}
                better={one.better}
                worse={one.worse}
                cost={`${perMinute(one.cents_per_minute)}, billed by them to your account (${one.price_source})`}
                audio={one.audio_goes_to}
              />
            </span>
          </label>
        ))}
      </fieldset>

      {chosen !== now ? (
        <ConfirmButton
          label={chosen === CARDEA ? GO_BACK : ASK_TO_SWITCH}
          run={(confirm) => ask(chosen === CARDEA ? 'back' : 'switch', confirm)}
        />
      ) : null}

      {offer && chosen === now ? (
        <div className="stack phone-agent-setup" data-adapter={offer.adapter}>
          <h3>1. The key</h3>
          {ready ? (
            <details>
              <summary>The key works. Replace it</summary>
              <AdapterKeyForm receptionist={slug} adapter={offer.adapter} onStored={reload} />
            </details>
          ) : (
            <>
              {options.reason ? <p className="small">{options.reason}</p> : null}
              <AdapterKeyForm receptionist={slug} adapter={offer.adapter} onStored={reload} />
            </>
          )}
          {ready ? (
            <>
              <h3>
                <label htmlFor={`${name}-voice`}>2. The voice</label>
              </h3>
              <select
                id={`${name}-voice`}
                className="field"
                value={voice}
                onChange={(event) => setVoice(event.target.value)}
              >
                {options.voices.map((one) => (
                  <option key={one.id} value={one.id}>
                    {one.name}
                  </option>
                ))}
              </select>
              <h3>
                <label htmlFor={`${name}-number`}>3. The number</label>
              </h3>
              <p className="small muted" id={`${name}-number-note`}>
                One of the numbers already in your {company} account. Cardea never buys one.
              </p>
              <select
                id={`${name}-number`}
                className="field"
                value={number}
                aria-describedby={`${name}-number-note`}
                onChange={(event) => setNumber(event.target.value)}
              >
                {options.numbers.map((one) => (
                  <option key={one.number} value={one.number} disabled={one.taken}>
                    {one.number}
                    {one.taken ? ', a Cardea line answers it' : ''}
                  </option>
                ))}
              </select>
              <div className="before-publishing" role="note" aria-label="Before it takes calls">
                <p>
                  <strong>Before it takes calls</strong>
                </p>
                <ul>
                  {BEFORE_PUBLISHING(company).map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </div>
              <ConfirmButton
                label={ASK_TO_PUBLISH}
                run={(confirm) => ask('publish', confirm)}
                disabled={voice === '' || number === ''}
              />
            </>
          ) : null}
          {published ? (
            <div className="try-it" data-published={published.agent_id}>
              <h3>{TRY_IT_ON}</h3>
              {published.number ? (
                <p>
                  Call <a href={`tel:${published.number}`}>{published.number}</a>. {company} answers, and the call shows
                  in Conversations once it ends.
                </p>
              ) : (
                <p>The agent is at {company} but on no number yet.</p>
              )}
            </div>
          ) : null}
          <ConfirmButton label={GO_BACK} variant="secondary" run={(confirm) => ask('back', confirm)} />
        </div>
      ) : null}

      {asked.kind === 'failed' ? <StatusLine tone="bad">{asked.message}</StatusLine> : null}
      {asked.kind === 'done' ? <StatusLine tone="ok">{asked.message}</StatusLine> : null}
      {asked.kind === 'pending' ? (
        <div className="pending-approval" data-approval={asked.approval.id}>
          <StatusLine tone="warn">{WAITING}. Nothing changed yet.</StatusLine>
          <ApproveHere key={asked.approval.id} id={asked.approval.id} onApproved={approved(asked.what)} />
        </div>
      ) : null}
      {back ? (
        <div className="went-back" role="status">
          {back.removed ? (
            <StatusLine tone="ok">{removedWords(back.removed, backFrom)}</StatusLine>
          ) : (
            <StatusLine tone="ok">Cardea answers again. Nothing was published at the other company.</StatusLine>
          )}
          {back.left && back.left.length > 0 ? (
            <>
              <p className="small">Still there, to remove by hand:</p>
              <ul className="small">
                {back.left.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
