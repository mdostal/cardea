// The Knowledge screen (PANT-3520): what callers may hear about the company. It starts with one question, the web
// address, with "I have no website" beside it. What was found is one checked list: each fact with its page, to keep,
// edit or drop. What is missing leads into a short interview that asks only that. One approval at the end makes the
// kept facts sayable by the chosen receptionists. The list is kept by Cardea, so it is the same on every device.
//
// Everything a page, a file or a person said is drawn as marked text, never as markup and never as a link.
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { type CallResult, type Confirm, OperationError, type PendingApproval } from '../api/client';
import {
  type FactGroup,
  type FactUse,
  type KnowledgeChanged,
  type KnowledgeFact,
  type KnowledgeList,
  type Untrusted,
  untrustedAt,
} from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { useNameOf } from '../app/receptionists';
import { useSelection, useServices } from '../app/services';
import { Button } from '../components/Button';
import { ConfirmButton } from '../components/ConfirmButton';
import { EmptyState } from '../components/EmptyState';
import { StatusLine } from '../components/StatusLine';
import { UntrustedCard, UntrustedText } from '../components/UntrustedText';
import { useFromSetup } from '../setup/BackToSetup';
import { BACK_TO_SETUP, SETUP_RETURN_PATH } from '../setup/paths';
import { TheirFacts, useKnower } from '../talk/knows';
import { TalkWith } from './Talk';

export const KNOWLEDGE_PATH = '/knowledge';
/** Asks for the facts that are shared already, in place of a kept list. */
export const SHARED_BEFORE = 'shared';
const POLL_MS = 1500;
const FILE_MAX_BYTES = 2_000_000;

const GROUPS: readonly [FactGroup, string][] = [
  ['company', 'Company'],
  ['services', 'Services'],
  ['prices', 'Prices'],
  ['questions', 'Questions'],
  ['contact', 'Hours and contact'],
  ['people', 'People'],
  ['policies', 'Policies'],
];
const RULES: Record<Exclude<FactUse, 'say'>, string> = {
  never_say: 'Never say',
  put_through: 'Put through to a person',
};
const LOOKS = { name: 'Name', logo: 'Logo', colour: 'Colour', link: 'Link' } as const;
const PAGE_STATES = {
  read: 'read',
  empty: 'nothing to use',
  not_allowed: 'the site asks readers to stay out',
  not_read: 'did not open',
} as const;
/** Where the answer to a missing question goes when it is typed instead of spoken. */
const GAP_FACTS: Record<KnowledgeList['gaps'][number]['id'], { group?: FactGroup; use?: FactUse; title?: string }> = {
  services: { group: 'services', title: 'What we offer' },
  prices: { group: 'prices', title: 'Prices' },
  hours: { group: 'contact', title: 'Opening hours' },
  reach: { use: 'put_through' },
  never_say: { use: 'never_say' },
};

interface Loaded {
  data: KnowledgeList;
  untrusted: Untrusted;
}

/** A fact with its own words, read from the marked part of the answer. */
interface Fact extends KnowledgeFact {
  title: string;
  body: string;
  source: string | null;
  sourceLine: string | null;
  before: string | null;
  heardNow: string | null;
}

/** Runs one change of the list, says what went wrong, and reads the list again. */
type Change = (run: () => Promise<CallResult<unknown>>) => Promise<boolean>;

const failed = (error: unknown): string =>
  error instanceof OperationError ? error.message : 'That did not work. Try again.';

function factsOf({ data, untrusted }: Loaded): Fact[] {
  return data.facts.map((fact, i) => {
    const text = (field: string) => untrustedAt(untrusted, `facts[${i}].${field}`)?.text;
    return {
      ...fact,
      title: text('title') ?? '',
      body: text('body') ?? '',
      source: text('source') ?? null,
      sourceLine: text('source_line') ?? null,
      before: text('before') ?? null,
      heardNow: text('heard_now') ?? null,
    };
  });
}

export function Knowledge() {
  const { slug } = useSelection();
  const fromSetup = useFromSetup();
  return (
    <section className="stack knowledge" aria-labelledby="screen-title">
      {fromSetup ? (
        <p className="small">
          <Link href={SETUP_RETURN_PATH}>{BACK_TO_SETUP}</Link>
        </p>
      ) : null}
      <h1 id="screen-title">Knowledge</h1>
      {slug ? (
        <List key={slug} slug={slug} />
      ) : (
        <EmptyState title="No receptionist selected">Choose a receptionist in the top bar.</EmptyState>
      )}
    </section>
  );
}

function List({ slug }: { slug: string }) {
  const { client } = useServices();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const latest = useRef(0);

  const reload = useCallback(async () => {
    latest.current += 1;
    const mine = latest.current;
    try {
      const result = await client.call('knowledge.facts.list', { slug });
      if (mine === latest.current && result.kind === 'done') setLoaded(result);
    } catch (error) {
      if (mine === latest.current) setProblem(failed(error));
    }
  }, [client, slug]);

  useEffect(() => {
    void reload();
    return () => {
      latest.current += 1;
    };
  }, [reload]);

  const reading = loaded?.data.reading?.state === 'reading';
  useEffect(() => {
    if (!reading) return;
    const timer = setInterval(() => void reload(), POLL_MS);
    return () => clearInterval(timer);
  }, [reading, reload]);

  const change: Change = useCallback(
    async (run) => {
      setProblem(null);
      let done = true;
      try {
        await run();
      } catch (error) {
        setProblem(failed(error));
        done = false;
      }
      await reload();
      return done;
    },
    [reload],
  );

  if (loaded === null) {
    return problem ? <StatusLine tone="bad">{problem}</StatusLine> : <p className="muted">Reading what is known...</p>;
  }
  const { data, untrusted } = loaded;
  const facts = factsOf(loaded);
  const empty = facts.length === 0 && data.others.length === 0;
  const checked = facts.some(({ state }) => state === 'kept' || state === 'shared');
  // Shared, and yet no caller hears it: this receptionist does not answer from them. Its facts are kept, and are
  // not called heard until answering is on (PANT-3557).
  const quiet = data.receptionists.some((one) => one.slug === slug && !one.answering);
  const shared = data.others.length + facts.filter(({ state }) => state === 'shared').length;
  const silent = shared > 0 && quiet;
  return (
    <>
      <p className="muted">What callers may hear about your company. They hear nothing until you approve it.</p>
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      {empty && !reading ? (
        <>
          <Elsewhere slug={slug} />
          <FirstQuestion slug={slug} change={change} reading={data.reading} />
        </>
      ) : (
        <>
          {data.reading ? <Reading slug={slug} loaded={loaded} change={change} /> : null}
          <Facts slug={slug} facts={facts} change={change} heard={!quiet} />
          <Look slug={slug} loaded={loaded} change={change} />
          {reading ? null : <Gaps slug={slug} gaps={data.gaps} change={change} />}
          {data.list !== null && !reading ? (
            <Share key={data.list} slug={slug} loaded={loaded} list={data.list} reload={reload} />
          ) : silent && !reading ? (
            <Share
              key={SHARED_BEFORE}
              slug={slug}
              loaded={loaded}
              list={SHARED_BEFORE}
              shared={shared}
              reload={reload}
            />
          ) : checked && data.open === 0 && !reading ? (
            <StatusLine tone="ok" still>
              Everything you kept is shared.
            </StatusLine>
          ) : null}
          <details className="card">
            <summary>Add more</summary>
            <AddMore slug={slug} change={change} website />
          </details>
          {data.others.length > 0 ? (
            <details className="card">
              <summary>
                {quiet ? 'Kept, added elsewhere' : 'Already shared, added elsewhere'} ({data.others.length})
              </summary>
              {quiet ? <p className="small muted">Callers hear these once answering is on.</p> : null}
              <ul className="stack">
                {data.others.map(({ id }, i) => {
                  const title = untrustedAt(untrusted, `others[${i}].title`)?.text ?? id;
                  return (
                    <li key={id} className="stack">
                      <UntrustedText
                        source="operator"
                        label={title}
                        text={untrustedAt(untrusted, `others[${i}].body`)?.text ?? ''}
                      />
                      <StopSharing slug={slug} entry={id} title={title} change={change} />
                    </li>
                  );
                })}
              </ul>
            </details>
          ) : null}
        </>
      )}
    </>
  );
}

/** With no fact of its own: what another receptionist here knows, in one press, or that it uses that already. */
function Elsewhere({ slug }: { slug: string }) {
  const [round, setRound] = useState(0);
  const knower = useKnower(slug, true, round);
  if (!knower) return null;
  return (
    <div className="card stack">
      {knower.uses ? (
        <StatusLine tone="ok" still>
          It answers from the {knower.facts === 1 ? 'one fact' : `${knower.facts} facts`} of {knower.name}.
        </StatusLine>
      ) : (
        <TheirFacts slug={slug} knower={knower} onStored={() => setRound((n) => n + 1)} />
      )}
    </div>
  );
}

// --- where it comes from ---------------------------------------------------------------------------

function WebsiteForm({ slug, change, primary = false }: { slug: string; change: Change; primary?: boolean }) {
  const { client } = useServices();
  const [busy, setBusy] = useState(false);
  const read = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const address = String(new FormData(event.currentTarget).get('address') ?? '').trim();
    if (address === '') return;
    setBusy(true);
    await change(() => client.call('knowledge.site.read', { slug, address }));
    setBusy(false);
  };
  return (
    <form className="knowledge-ask" onSubmit={(event) => void read(event)}>
      <label className="knowledge-wide">
        Web address
        <input
          className="field"
          name="address"
          inputMode="url"
          autoComplete="url"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="example.com"
          required
        />
      </label>
      <Button type="submit" variant={primary ? 'primary' : 'secondary'} disabled={busy}>
        Read my website
      </Button>
    </form>
  );
}

function FirstQuestion({ slug, change, reading }: { slug: string; change: Change; reading: KnowledgeList['reading'] }) {
  const [without, setWithout] = useState(false);
  return (
    <div className="card stack">
      <h2>{without ? 'Tell Cardea about your company' : 'What is your web address?'}</h2>
      {reading?.reason ? <StatusLine tone="warn">{reading.reason}</StatusLine> : null}
      {reading && !reading.reason ? (
        <StatusLine tone="warn">Nothing on that website says what a caller would ask about.</StatusLine>
      ) : null}
      {without ? (
        <AddMore slug={slug} change={change} />
      ) : (
        <>
          <p>Cardea reads your main pages and shows you what it found. You decide what callers hear.</p>
          <WebsiteForm slug={slug} change={change} primary />
        </>
      )}
      <Button variant="quiet" onClick={() => setWithout(!without)}>
        {without ? 'I have a website' : 'I have no website'}
      </Button>
    </div>
  );
}

function AddMore({ slug, change, website = false }: { slug: string; change: Change; website?: boolean }) {
  const { client } = useServices();
  const [text, setText] = useState('');
  const [note, setNote] = useState<string | null>(null);

  const take = async (from: { name?: string; text: string }) => {
    setNote(null);
    return change(async () => {
      const result = await client.call('knowledge.facts.text', { slug, from });
      if (result.kind === 'done') setNote(found(result.data));
      return result;
    });
  };
  const file = async (chosen: File | undefined) => {
    if (chosen === undefined) return;
    if (chosen.size > FILE_MAX_BYTES) setNote('Choose a text file of at most 2 MB.');
    else await take({ name: chosen.name, text: await chosen.text() });
  };
  return (
    <div className="stack">
      {website ? <WebsiteForm slug={slug} change={change} /> : null}
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void take({ text }).then((done) => done && setText(''));
        }}
      >
        <label>
          Paste some text
          <textarea
            className="field"
            rows={5}
            value={text}
            placeholder="What you do, what it costs, when you are open"
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        <div className="actions">
          <Button type="submit" variant="secondary" disabled={text.trim() === ''}>
            Use this text
          </Button>
        </div>
      </form>
      <label>
        Or choose a text, Markdown or HTML file
        <input
          type="file"
          className="field"
          accept=".txt,.md,.markdown,.html,.htm"
          onChange={(event) => {
            const input = event.currentTarget;
            void file(input.files?.[0]).then(() => {
              input.value = '';
            });
          }}
        />
      </label>
      <HandForm slug={slug} change={change} />
      {note ? <StatusLine tone="info">{note}</StatusLine> : null}
    </div>
  );
}

const found = ({ added }: KnowledgeChanged): string =>
  added === 0 ? 'Nothing new in it.' : `${added} ${added === 1 ? 'fact' : 'facts'} added to the list. Check them.`;

function GroupChoice({ value }: { value: FactGroup }) {
  return (
    <label>
      Group
      <select className="field" name="group" defaultValue={value}>
        {GROUPS.map(([group, label]) => (
          <option key={group} value={group}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}

function HandForm({ slug, change }: { slug: string; change: Change }) {
  const { client } = useServices();
  const add = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const typed = new FormData(form);
    const done = await change(() =>
      client.call('knowledge.facts.add', {
        slug,
        group: typed.get('group') as FactGroup,
        title: String(typed.get('title')),
        body: String(typed.get('body')),
      }),
    );
    if (done) form.reset();
  };
  return (
    <details>
      <summary>Write a fact yourself</summary>
      <form className="stack" onSubmit={(event) => void add(event)} autoComplete="off">
        <GroupChoice value="company" />
        <label>
          Title
          <input className="field" name="title" maxLength={120} placeholder="Parking" required />
        </label>
        <label>
          What callers may hear
          <textarea className="field" name="body" rows={3} maxLength={600} placeholder="Behind the shop." required />
        </label>
        <div className="actions">
          <Button type="submit" variant="secondary">
            Add it
          </Button>
        </div>
      </form>
    </details>
  );
}

const ENDED = {
  done: 'Read',
  stopped: 'Stopped after',
  too_slow: 'The site answers slowly, so reading ended after',
  failed: 'Read',
  reading: 'Reading:',
} as const;

function Reading({ slug, loaded, change }: { slug: string; loaded: Loaded; change: Change }) {
  const { client } = useServices();
  const { reading } = loaded.data;
  if (reading === null) return null;
  const pages = reading.pages.filter(({ state }) => state === 'read' || state === 'empty').length;
  const going = reading.state === 'reading';
  const count = `${ENDED[reading.state]} ${pages} ${pages === 1 ? 'page' : 'pages'}${going ? ' so far' : '.'}`;
  return (
    <div className="card stack" aria-busy={going}>
      <StatusLine tone={going ? 'info' : reading.state === 'done' ? 'ok' : 'warn'}>
        {reading.reason ?? count}
      </StatusLine>
      {going ? (
        <div className="actions">
          <Button variant="secondary" onClick={() => void change(() => client.call('knowledge.site.stop', { slug }))}>
            Stop
          </Button>
        </div>
      ) : null}
      {reading.left_out > 0 ? (
        <p className="small muted">
          {reading.left_out} {reading.left_out === 1 ? 'line was' : 'lines were'} left out: they talk to an assistant
          and not to your callers, or the list is full.
        </p>
      ) : null}
      {reading.pages.length > 0 ? (
        <details>
          <summary className="small">Pages</summary>
          <ul className="small knowledge-pages" aria-label="Pages">
            {reading.pages.map(({ state, facts }, i) => {
              const address = untrustedAt(loaded.untrusted, `reading.pages[${i}].address`)?.text ?? '';
              return (
                <li key={address}>
                  <span className="knowledge-source">{address}</span>:{' '}
                  {state === 'read' ? `${facts} ${facts === 1 ? 'fact' : 'facts'}` : PAGE_STATES[state]}
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

// --- the list ------------------------------------------------------------------------------------

function Facts({ slug, facts, change, heard }: { slug: string; facts: Fact[]; change: Change; heard: boolean }) {
  const { client } = useServices();
  const decide = (choice: { keep?: number[]; drop?: number[]; undo?: number[] }) =>
    change(() => client.call('knowledge.facts.choose', { slug, ...choice }));
  const shown = facts.filter(({ state }) => state !== 'dropped');
  const dropped = facts.filter(({ state }) => state === 'dropped');
  const rules = shown.filter(({ use }) => use !== 'say');
  const row = (fact: Fact) => (
    <FactRow key={fact.id} slug={slug} fact={fact} change={change} decide={decide} heard={heard} />
  );
  return (
    <>
      {GROUPS.map(([group, label]) => {
        const here = shown.filter((fact) => fact.group === group && fact.use === 'say');
        if (here.length === 0) return null;
        const open = here.filter(({ state }) => state === 'open');
        const together = open.filter(({ look }) => !look);
        return (
          <section key={group} className="card stack" aria-label={label}>
            <div className="card-h">
              <h2>{label}</h2>
              {together.length > 1 ? (
                <Button variant="secondary" onClick={() => void decide({ keep: together.map(({ id }) => id) })}>
                  Keep these {together.length}
                </Button>
              ) : null}
            </div>
            {together.length > 1 && together.length < open.length ? (
              <p className="small muted">Prices and opening times are kept one by one.</p>
            ) : null}
            <UntrustedCard mark="From the page or person named">
              <ul className="knowledge-facts">{here.map(row)}</ul>
            </UntrustedCard>
          </section>
        );
      })}
      {rules.length > 0 ? (
        <section className="card stack" aria-label="Rules for your receptionists">
          <h2>Rules for your receptionists</h2>
          <p className="small muted">Callers never hear these.</p>
          <UntrustedCard mark="From the person who wrote it">
            <ul className="knowledge-facts">{rules.map(row)}</ul>
          </UntrustedCard>
        </section>
      ) : null}
      {dropped.length > 0 ? (
        <details className="card">
          <summary>Dropped ({dropped.length})</summary>
          <UntrustedCard mark="From outside">
            <ul className="knowledge-facts">
              {dropped.map((fact) => (
                <li key={fact.id} className="knowledge-fact">
                  <UntrustedText bare said="" source="party" text={`${fact.title}: ${fact.body}`} />
                  <div className="actions">
                    <Button
                      variant="secondary"
                      aria-label={`Take back: ${fact.title}`}
                      onClick={() => void decide({ undo: [fact.id] })}
                    >
                      Take back
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          </UntrustedCard>
        </details>
      ) : null}
    </>
  );
}

function StopSharing({ slug, entry, title, change }: { slug: string; entry: string; title: string; change: Change }) {
  const { client } = useServices();
  const run = (confirm: Confirm) => change(() => client.call('knowledge.remove', { slug, id: entry }, { confirm }));
  return <ConfirmButton label={`Stop sharing: ${title}`} variant="quiet" run={run} />;
}

interface FactRowProps {
  slug: string;
  fact: Fact;
  change: Change;
  decide(choice: { keep?: number[]; drop?: number[] }): Promise<boolean>;
  /** Callers hear a shared fact; false while answering is off, when it is only kept. */
  heard: boolean;
}

function FactRow({ slug, fact, change, decide, heard }: FactRowProps) {
  const { client } = useServices();
  const [editing, setEditing] = useState(false);
  const { id, title, body, state } = fact;
  const rule = fact.use !== 'say';
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const typed = new FormData(event.currentTarget);
    const next = {
      body: String(typed.get('body')),
      ...(rule ? {} : { title: String(typed.get('title')), group: typed.get('group') as FactGroup }),
    };
    if (await change(() => client.call('knowledge.facts.edit', { slug, id, ...next }))) setEditing(false);
  };
  if (editing) {
    return (
      <li className="knowledge-fact" data-fact={id}>
        <form className="stack" onSubmit={(event) => void save(event)} autoComplete="off">
          {rule ? null : (
            <>
              <label>
                Title
                <input className="field" name="title" defaultValue={title} maxLength={120} required />
              </label>
              <GroupChoice value={fact.group} />
            </>
          )}
          <label>
            {rule ? RULES[fact.use as keyof typeof RULES] : 'What callers may hear'}
            <textarea className="field" name="body" defaultValue={body} rows={3} maxLength={600} required />
          </label>
          <div className="actions">
            <Button type="submit">Save</Button>
            <Button variant="secondary" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </form>
      </li>
    );
  }
  return (
    <li className="knowledge-fact" data-fact={id} data-state={state}>
      <p className="knowledge-title">
        <UntrustedText bare said="" source="party" text={title} />
        {state === 'kept' ? <span className="badge">Kept, not shared yet</span> : null}
        {state === 'shared' ? (
          <span className="badge">
            {rule ? 'In use' : heard ? 'Callers hear this' : 'Kept, heard once answering is on'}
          </span>
        ) : null}
      </p>
      <UntrustedText bare said="" source="party" text={body} />
      {fact.before !== null ? (
        <p className="small">
          The page changed. It said: <UntrustedText bare said="" source="party" text={fact.before} />
        </p>
      ) : null}
      {fact.heardNow !== null ? (
        <p className="small">
          Callers still hear: <UntrustedText bare said="" source="party" text={fact.heardNow} />
        </p>
      ) : null}
      {fact.gone ? <p className="small">Its page does not say this any more.</p> : null}
      <p className="small muted knowledge-source">
        {fact.source ?? (fact.from === 'talk' ? 'From your interview' : 'Written by hand')}
        {fact.edited ? ', edited' : ''}
      </p>
      <div className="actions">
        {state === 'open' ? (
          <Button variant="secondary" aria-label={`Keep: ${title}`} onClick={() => void decide({ keep: [id] })}>
            Keep
          </Button>
        ) : null}
        <Button variant="quiet" aria-label={`Edit: ${title}`} onClick={() => setEditing(true)}>
          Edit
        </Button>
        {fact.entry !== null && state === 'shared' ? (
          <StopSharing slug={slug} entry={fact.entry} title={title} change={change} />
        ) : state !== 'shared' ? (
          <Button variant="quiet" aria-label={`Drop: ${title}`} onClick={() => void decide({ drop: [id] })}>
            Drop
          </Button>
        ) : null}
      </div>
    </li>
  );
}

// --- the look ------------------------------------------------------------------------------------

function Look({ slug, loaded, change }: { slug: string; loaded: Loaded; change: Change }) {
  const { client } = useServices();
  const looks = loaded.data.looks
    .map((look, i) => ({
      ...look,
      value: untrustedAt(loaded.untrusted, `looks[${i}].value`)?.text ?? '',
      image: untrustedAt(loaded.untrusted, `looks[${i}].image`)?.text ?? null,
    }))
    .filter(({ state }) => state !== 'dropped');
  if (looks.length === 0) return null;
  const decide = (choice: { keep?: number[]; drop?: number[] }) =>
    void change(() => client.call('knowledge.look.choose', { slug, ...choice }));
  return (
    <section className="card stack" aria-label="Name and look">
      <h2>Name and look</h2>
      <p className="small muted">Keep what is yours. Cardea remembers it for your screens and changes nothing now.</p>
      <UntrustedCard mark="From your website">
        <ul className="knowledge-facts">
          {looks.map(({ id, field, value, image, state }) => (
            <li key={id} className="knowledge-fact">
              <p className="knowledge-title">
                {LOOKS[field]}
                {state === 'kept' ? <span className="badge">Kept</span> : null}
              </p>
              {image?.startsWith('data:image/') ? (
                <img className="knowledge-logo" src={image} alt="The logo found" />
              ) : null}
              <span className="row">
                {field === 'colour' && /^#[\da-f]{3,6}$/.test(value) ? (
                  <svg className="knowledge-swatch" viewBox="0 0 1 1" aria-hidden="true">
                    <rect width="1" height="1" fill={value} />
                  </svg>
                ) : null}
                <span className="knowledge-source">
                  <UntrustedText bare said="" source="party" text={value} />
                </span>
              </span>
              <div className="actions">
                {state === 'open' ? (
                  <Button
                    variant="secondary"
                    aria-label={`Keep the ${field}: ${value}`}
                    onClick={() => decide({ keep: [id] })}
                  >
                    Keep
                  </Button>
                ) : null}
                <Button
                  variant="quiet"
                  aria-label={`Drop the ${field}: ${value}`}
                  onClick={() => decide({ drop: [id] })}
                >
                  Drop
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </UntrustedCard>
    </section>
  );
}

// --- what is missing -------------------------------------------------------------------------------

function Gaps({ slug, gaps, change }: { slug: string; gaps: KnowledgeList['gaps']; change: Change }) {
  const { client } = useServices();
  const [interview, setInterview] = useState<string | null>(null);
  if (gaps.length === 0 && interview === null) return null;
  const takeOver = async () => {
    if (interview !== null) await change(() => client.call('knowledge.facts.talk', { slug, interview }));
  };
  return (
    <section className="card stack" aria-label="What I could not find">
      <h2>What I could not find</h2>
      {interview === null ? (
        <>
          <ul className="stack knowledge-gaps">
            {gaps.map(({ id, question }) => (
              <li key={id}>
                <form
                  className="knowledge-ask"
                  autoComplete="off"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const body = String(new FormData(event.currentTarget).get('body') ?? '');
                    void change(() => client.call('knowledge.facts.add', { slug, ...GAP_FACTS[id], body }));
                  }}
                >
                  <label className="knowledge-wide">
                    {question}
                    <input className="field" name="body" maxLength={600} required />
                  </label>
                  <Button type="submit" variant="secondary" aria-label={`Add the answer: ${question}`}>
                    Add
                  </Button>
                </form>
              </li>
            ))}
          </ul>
          <div className="actions">
            <Button
              variant="secondary"
              onClick={() => setInterview(`gaps-${gaps.map(({ code }) => code).join('')}-${Date.now()}`)}
            >
              Answer by talking
            </Button>
          </div>
        </>
      ) : (
        <>
          <p>Cardea asks you only these questions. Your answers go into the list, where you can check them.</p>
          <TalkWith key={interview} slug={slug} interview={interview} onEnded={() => void takeOver()} />
          <div className="actions">
            <Button variant="quiet" onClick={() => void takeOver().then(() => setInterview(null))}>
              Back to the list
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

// --- the one approval ----------------------------------------------------------------------------

interface ShareProps {
  slug: string;
  loaded: Loaded;
  /** Names the kept facts word for word: with other words this is another request. */
  list: string;
  /** How many facts are shared already, when this asks about those (`SHARED_BEFORE`) and no new one. */
  shared?: number;
  reload(): Promise<void>;
}

function Share({ slug, loaded, list, shared, reload }: ShareProps) {
  const { client } = useServices();
  const nameOf = useNameOf();
  const { kept, open } = loaded.data;
  const receptionists = loaded.data.receptionists.map((one) => ({
    ...one,
    name: nameOf(one.slug),
  }));
  const [chosen, setChosen] = useState<readonly string[]>(() =>
    receptionists.filter((one) => one.slug !== slug && one.uses && one.why_not === null).map((one) => one.slug),
  );
  const [answering, setAnswering] = useState(shared !== undefined);
  const [waiting, setWaiting] = useState<PendingApproval | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const own = receptionists.find((one) => one.slug === slug);
  const picked = receptionists.filter((one) => one.slug === slug || chosen.includes(one.slug));
  const changes = picked.flatMap((one) => (answering ? one.changes_answering : one.changes));
  const silent = picked.some((one) => !one.answering);

  const ask = async () => {
    setProblem(null);
    setBusy(true);
    try {
      const result = await client.call('knowledge.facts.share', { slug, list, others: [...chosen], answering });
      if (result.kind === 'pending_approval') setWaiting(result.approval);
      else await reload();
    } catch (error) {
      setProblem(failed(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card stack" aria-label="Let callers hear it">
      <h2>Let callers hear it</h2>
      {waiting ? (
        <ApproveHere id={waiting.id} onApproved={() => void reload()} onRefused={() => setWaiting(null)} />
      ) : own?.why_not ? (
        <StatusLine tone="warn">{own.why_not}</StatusLine>
      ) : (
        <>
          {shared === undefined ? (
            <p>
              You kept {kept} {kept === 1 ? 'fact' : 'facts'}.
              {open > 0
                ? ` ${open} more ${open === 1 ? 'waits' : 'wait'} for you to look at; you can share those later.`
                : ''}
            </p>
          ) : (
            <p>
              {shared === 1 ? '1 fact is' : `${shared} facts are`} kept. Callers hear {shared === 1 ? 'it' : 'them'}{' '}
              once answering is on, after one approval that names each change.
            </p>
          )}
          {receptionists.length > 1 ? (
            <fieldset className="knowledge-readers">
              <legend>Who else may use them?</legend>
              {receptionists
                .filter((one) => one.slug !== slug)
                .map((one) => (
                  <div key={one.slug}>
                    <label className="knowledge-tick">
                      <input
                        type="checkbox"
                        checked={chosen.includes(one.slug)}
                        disabled={one.why_not !== null}
                        onChange={(event) =>
                          setChosen(
                            event.currentTarget.checked
                              ? [...chosen, one.slug]
                              : chosen.filter((other) => other !== one.slug),
                          )
                        }
                      />
                      {one.name}
                    </label>
                    {one.why_not ? (
                      <p className="small muted">{one.why_not}</p>
                    ) : one.uses ? (
                      <p className="small muted">It uses your shared facts already.</p>
                    ) : null}
                  </div>
                ))}
            </fieldset>
          ) : null}
          {silent && shared === undefined ? (
            <div>
              <label className="knowledge-tick">
                <input
                  type="checkbox"
                  checked={answering}
                  onChange={(event) => setAnswering(event.currentTarget.checked)}
                />
                Switch on answering
              </label>
              <p className="small muted">Without it, a receptionist that only takes messages goes on doing so.</p>
            </div>
          ) : null}
          {changes.length > 0 ? (
            <ul className="small" aria-label="What else changes">
              {changes.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : null}
          {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
          <div className="actions">
            <Button disabled={busy} onClick={() => void ask()}>
              {shared === undefined ? 'Read it once more and approve' : 'Switch on answering'}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
