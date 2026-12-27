// How a receptionist thinks (PANT-3537, D134), in plain words: the quick model alone, or with a deep thinker behind
// it, which model does each and what 100 calls cost. One part for every page that shows it: it reads
// `settings.thinking` itself and needs only the receptionist. `brain.mode` and `brain.model` are protected, so a
// change is a pending approval that a signed-in person approves right here (D110).
import { useCallback, useEffect, useId, useState } from 'react';
import { Link } from 'wouter';
import { type Confirm, OperationError, type PendingApproval } from '../api/client';
import type { Operations } from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { useServices } from '../app/services';
import { ConfirmButton } from '../components/ConfirmButton';
import { StatusLine } from '../components/StatusLine';
import { AdapterKeyForm } from '../setup/AdapterKeyForm';
import { WAITING } from '../wizard/Review';

export type ThinkingView = Operations['settings.thinking']['output'];
type Mode = ThinkingView['now'];

const idOf = (model: { adapter: string; model: string }) => `${model.adapter}/${model.model}`;

const price = (dollars: number | null) =>
  dollars === null ? 'cost not known' : `about $${dollars.toFixed(2)} for 100 calls`;

/** The two models in one line, for the pages that only name them. */
export function modelsLine({ front, deep, now }: Pick<ThinkingView, 'front' | 'deep' | 'now'>): string {
  if (front === null) return 'No model yet.';
  return now === 'layered' && deep !== null
    ? `${front.model} talks, ${deep.model} thinks behind it.`
    : `${front.model} does the talking and the thinking.`;
}

/** What `settings.thinking` says of one receptionist; null while it is read or when it cannot be. */
export function useThinking(slug: string): { view: ThinkingView | null; reload(): void } {
  const { client } = useServices();
  const [view, setView] = useState<ThinkingView | null>(null);
  const load = useCallback(async () => {
    const result = await client.call('settings.thinking', { slug });
    if (result.kind === 'done') setView(result.data);
  }, [client, slug]);
  const reload = useCallback(() => void load().catch(() => setView(null)), [load]);
  useEffect(() => {
    setView(null);
    reload();
  }, [reload]);
  return { view, reload };
}

/** One line for an assistant's page: both models, and the way to change them. */
export function ThinksWith({ slug }: { slug: string }) {
  const { view } = useThinking(slug);
  if (view === null) return null;
  return (
    <p className="small thinks-with">
      {modelsLine(view)} <Link href="/settings">Change</Link>
    </p>
  );
}

type Saved =
  | { kind: 'idle' }
  | { kind: 'saved' }
  | { kind: 'pending'; approval: PendingApproval }
  | { kind: 'failed'; message: string };

/** The setting that turns `view` into the choice made. */
export function changeFor(view: ThinkingView, mode: Mode, deep: string): { key: string; value: string } {
  if (mode === 'quick') return { key: 'brain.mode', value: 'quick' };
  const picked = view.choices.find((choice) => idOf(choice) === deep);
  if (picked === undefined || (view.deep !== null && idOf(view.deep) === deep)) {
    return { key: 'brain.mode', value: 'layered' };
  }
  if (picked.usual) return { key: 'brain.model', value: 'default' };
  return { key: 'brain.model', value: picked.adapter === view.front?.adapter ? picked.model : idOf(picked) };
}

/** Asks for one change of a setting and says where it stands; both parts of the page use it. */
function useAsk(slug: string, changed: () => void) {
  const { client } = useServices();
  const [saved, setSaved] = useState<Saved>({ kind: 'idle' });
  const ask = async (change: { key: string; value: string }, confirm: Confirm) => {
    try {
      const result = await client.call('settings.set', { slug, ...change }, { confirm });
      if (result.kind === 'pending_approval') setSaved({ kind: 'pending', approval: result.approval });
      else {
        setSaved({ kind: 'saved' });
        changed();
      }
    } catch (error) {
      setSaved({ kind: 'failed', message: error instanceof OperationError ? error.message : 'Not saved; try again.' });
    }
  };
  return { saved, ask, again: () => setSaved({ kind: 'idle' }) };
}

function Standing({ saved, changed }: { saved: Saved; changed(): void }) {
  if (saved.kind === 'saved') return <StatusLine tone="ok">Saved</StatusLine>;
  if (saved.kind === 'failed') return <StatusLine tone="bad">{saved.message}</StatusLine>;
  if (saved.kind !== 'pending') return null;
  return (
    <div className="pending-approval" data-approval={saved.approval.id}>
      <StatusLine tone="warn">{WAITING}. Nothing changed yet.</StatusLine>
      <ApproveHere id={saved.approval.id} onApproved={changed} />
    </div>
  );
}

type Talks = ThinkingView['talks'][number];

/** What a model is like to talk to, from the figures of the study. */
export function talkNote({ wait_ms, understood, cost }: Talks): string {
  const parts = [
    wait_ms === null ? 'Not timed yet' : `Thinks for about ${(wait_ms / 1000).toFixed(1)} seconds before it answers`,
    ...(understood === null ? [] : [`got ${understood} of 100 test questions right`]),
    price(cost),
  ];
  return `${parts.join(', ')}.`;
}

/** Who does the talking (PANT-3629): quicker or better, side by side, of the company in use. */
function TalkChoice({ view, slug, changed }: { view: ThinkingView; slug: string; changed(): void }) {
  const now = view.front?.model ?? '';
  const [model, setModel] = useState(now);
  const { saved, ask, again } = useAsk(slug, changed);
  const name = useId();
  if (view.talks.length < 2) return null;
  const timed = view.talks.filter((one) => one.wait_ms !== null);
  const best = Math.max(...timed.map((one) => one.understood ?? 0));
  const word = (one: Talks) =>
    one === timed[0] ? 'the quickest' : one.understood === best && best > 0 ? 'understands the most' : '';
  return (
    <div className="talk-model">
      <fieldset className="choices">
        <legend>Who does the talking</legend>
        {view.talks.map((one) => (
          <label className="choice" key={one.model}>
            <input
              type="radio"
              name={name}
              value={one.model}
              checked={one.model === model}
              onChange={() => {
                setModel(one.model);
                again();
              }}
            />
            <span>
              <strong>{one.model}</strong>
              {word(one) ? ` (${word(one)})` : ''}
              {one.model === now ? (
                <>
                  {' '}
                  <span className="badge ok">In use</span>
                </>
              ) : null}
              <span className="small muted"> {talkNote(one)}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <ConfirmButton
        label="Ask to switch the model"
        run={(confirm) => ask({ key: 'talk.model', value: model }, confirm)}
        disabled={model === now}
      />
      <Standing saved={saved} changed={changed} />
    </div>
  );
}

function Choice({ view, slug, changed }: { view: ThinkingView; slug: string; changed(): void }) {
  const usual = view.choices.find((choice) => choice.usual);
  const stored = view.deep === null ? undefined : idOf(view.deep);
  const first = stored ?? (usual === undefined ? undefined : idOf(usual)) ?? '';
  const [mode, setMode] = useState<Mode>(view.deep === null ? 'quick' : 'layered');
  const [deep, setDeep] = useState(first);
  const { saved, ask, again } = useAsk(slug, changed);
  const name = useId();
  const picked = view.choices.find((choice) => idOf(choice) === deep);
  // A model somebody typed at the terminal is not among the choices; it stays selectable.
  const typed = view.deep !== null && stored !== undefined && !view.choices.some((choice) => idOf(choice) === stored);
  const layeredCost = picked?.cost ?? (deep === stored ? view.layered_cost : null);
  const same = mode === (view.deep === null ? 'quick' : 'layered') && (mode === 'quick' || deep === stored);
  const noKey = mode === 'layered' && picked !== undefined && !picked.ready;

  const change = (update: () => void) => {
    update();
    again();
  };

  return (
    <>
      <fieldset className="choices">
        <legend className="visually-hidden">How it thinks</legend>
        <label className="choice">
          <input
            type="radio"
            name={name}
            value="layered"
            checked={mode === 'layered'}
            disabled={view.choices.length === 0 && !typed}
            onChange={() => change(() => setMode('layered'))}
          />
          <span>
            <strong>Quick with a deep thinker</strong> (recommended)
            <span className="small muted">
              {' '}
              It answers as fast, and a stronger model works out better questions and answers behind it. Callers hear
              one voice. {price(layeredCost).replace(/^./, (c) => c.toUpperCase())}.
            </span>
          </span>
        </label>
        <label className="choice">
          <input
            type="radio"
            name={name}
            value="quick"
            checked={mode === 'quick'}
            onChange={() => change(() => setMode('quick'))}
          />
          <span>
            <strong>Quick only</strong>
            <span className="small muted">
              {' '}
              One model does everything. {price(view.quick_cost).replace(/^./, (c) => c.toUpperCase())}.
            </span>
          </span>
        </label>
      </fieldset>

      <dl className="thinking-models">
        <div>
          <dt>Talks</dt>
          <dd>
            {view.front?.model} <span className="small muted">{view.front?.company}</span>{' '}
            <Link href="/settings/reconfigure/llm" aria-label="Change the company of the model that talks">
              Another company
            </Link>
          </dd>
        </div>
        {mode === 'layered' && deep !== '' ? (
          <div>
            <dt>
              <label htmlFor={`${name}-deep`}>Thinks behind it</label>
            </dt>
            <dd>
              <select
                id={`${name}-deep`}
                className="field"
                value={deep}
                onChange={(event) => change(() => setDeep(event.target.value))}
              >
                {typed ? <option value={stored}>{view.deep?.model}</option> : null}
                {view.choices.map((choice) => (
                  <option key={idOf(choice)} value={idOf(choice)}>
                    {choice.model} ({choice.company}){choice.usual ? ', the usual one' : ''}
                    {choice.ready ? '' : ', needs a key'}
                  </option>
                ))}
              </select>
            </dd>
          </div>
        ) : null}
      </dl>
      <p className="small muted">Typical prices as of {view.prices_as_of}, billed by the company, not Cardea.</p>
      {noKey ? (
        <div>
          <p className="small">There is no {picked.company} key here yet. Give it first, then ask for approval.</p>
          <AdapterKeyForm key={picked.adapter} receptionist={slug} adapter={picked.adapter} onStored={changed} />
        </div>
      ) : null}
      <ConfirmButton
        label="Ask for approval"
        run={(confirm) => ask(changeFor(view, mode, deep), confirm)}
        disabled={same || noKey}
      />
      <Standing saved={saved} changed={changed} />
    </>
  );
}

export function ThinkingPart({ slug }: { slug: string }) {
  const { view, reload } = useThinking(slug);
  if (view === null || view.front === null) return null;
  return (
    <section className="card settings-group" aria-label="How it thinks" data-group="thinking" data-now={view.now}>
      <h2>How it thinks</h2>
      <p className="small muted">Now: {modelsLine(view)} A change takes effect once a signed-in person approves it.</p>
      {view.problem ? <StatusLine tone="warn">{view.problem}</StatusLine> : null}
      <TalkChoice key={view.front.model} view={view} slug={slug} changed={reload} />
      <Choice key={`${view.mode}:${view.deep?.model ?? ''}`} view={view} slug={slug} changed={reload} />
    </section>
  );
}
