// "Your company" (PANT-3527): one field for the web address, or "I have no website", and one button. Cardea
// reads the site page by page with knowledge.scan and says what it finds while the facts appear, each with the page
// it came from. It reads aloud only after that press, and not when "Read it to me aloud" is off. Read text is
// data: it is drawn as marked text and never spoken as Cardea's own words, which name only counts and topics.
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { OperationError } from '../../api/client';
import { useServices } from '../../app/services';
import { isPersonal, WhomField } from '../../app/whom';
import { Button } from '../../components/Button';
import { StatusLine } from '../../components/StatusLine';
import { UntrustedCard, UntrustedText } from '../../components/UntrustedText';
import { DEMO_FILE, DEMO_NAME, DEMO_PAGE } from './demo';
import { useSpoken } from './speak';
import { type FirstFact, RECEPTIONIST_PATH, TOPIC_WORDS, topicsSaid, useFirst } from './state';

export const READ_SITE = 'Read my website';
export const READ_WORDS = 'Use these words';
export const READ_ALOUD = 'Read it to me aloud';
export const NO_WEBSITE = 'I have no website';
export const TRY_DEMO = 'Try a demo company';
/** Enough pages for the facts a caller asks about, and few enough to stay inside the first five minutes. */
export const PAGE_LIMIT = 12;
/** A page that takes longer is skipped, so a slow site or network never holds the page up. */
export const PAGE_WAIT_MS = 20000;

type Typed = { name: string; text: string };

async function keyOf(text: string) {
  if (!globalThis.crypto?.subtle) return text;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

const failure = (error: unknown) =>
  error instanceof OperationError ? error.message : 'Cardea could not be reached. Try again.';

const hostOf = (address: string) => {
  try {
    return new URL(address).hostname.replace(/^www\./, '');
  } catch {
    return address;
  }
};

/** With more facts than this the topics start closed, so the page stays short enough to look over. */
const FEW_FACTS = 12;

/** The facts by topic, in the order the topics were met. */
function topicsOf(facts: readonly FirstFact[]): { topic: string; facts: FirstFact[] }[] {
  const by = new Map<string, FirstFact[]>();
  for (const fact of facts) by.set(fact.topic, [...(by.get(fact.topic) ?? []), fact]);
  return Array.from(by, ([topic, list]) => ({ topic, facts: list }));
}

/** The page inside the site: "/pricing"; the name itself for typed text. */
const pathOf = (source: string) => {
  try {
    const { pathname } = new URL(source);
    return pathname === '/' ? 'your home page' : pathname;
  } catch {
    return source;
  }
};

/** A typed address as an https address: "example.com" is read as "https://example.com/". */
export function addressOf(typed: string): string | null {
  const text = typed.trim();
  if (text === '') return null;
  try {
    const url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`);
    return url.protocol === 'https:' && url.hostname.includes('.') ? url.href : null;
  } catch {
    return null;
  }
}

export function CompanyPlace() {
  const { client } = useServices();
  const { state, change } = useFirst();
  const [address, setAddress] = useState(state.site);
  const [without, setWithout] = useState(false);
  const [listen, setListen] = useState(true);
  const [name, setName] = useState('');
  const [about, setAbout] = useState('');
  const [busy, setBusy] = useState(false);
  const [pages, setPages] = useState(0);
  const [lines, setLines] = useState<string[]>([]);
  const [aloud, setAloud] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stop = useRef<AbortController | null>(null);
  const voice = useRef(false);
  const spoken = useSpoken();

  useEffect(
    () => () => {
      stop.current?.abort();
    },
    [],
  );

  const tell = (line: string) => {
    setLines((old) => [...old, line]);
    if (voice.current) spoken.say(line);
  };

  async function read(from: string | Typed, label: string, withVoice: boolean, company?: string) {
    stop.current?.abort();
    if (withVoice) spoken.begin();
    else spoken.hush();
    const controller = new AbortController();
    stop.current = controller;
    voice.current = withVoice;
    setAloud(voice.current);
    setBusy(true);
    setError(null);
    setLines([]);
    setPages(0);
    change({ facts: [], site: typeof from === 'string' ? from : '', ...(company ? { company } : {}) });
    tell(`Let me read ${label}.`);
    const queue = [from];
    const visited = new Set<string>();
    const keys = new Set<string>();
    const announced = new Set<string>();
    let found = 0;
    let skipped = 0;
    let named = company ?? '';
    try {
      for (let at = 0; at < queue.length; at++) {
        const page = queue[at] as string | Typed;
        if (visited.size >= PAGE_LIMIT || controller.signal.aborted) break;
        const id = typeof page === 'string' ? page : page.name;
        if (visited.has(id)) continue;
        visited.add(id);
        const one = new AbortController();
        const abort = () => one.abort();
        controller.signal.addEventListener('abort', abort);
        const timer = setTimeout(abort, PAGE_WAIT_MS);
        try {
          const res = await client.call(
            'knowledge.scan',
            { from: page, linked: page !== from },
            { signal: one.signal },
          );
          if (res.kind !== 'done' || controller.signal.aborted) break;
          const text = (key: string) => res.untrusted[key]?.text ?? '';
          const source = text('source');
          visited.add(source);
          setPages(visited.size);
          if (typeof from === 'string') {
            for (const key of Object.keys(res.untrusted)) {
              if (!/^links\[\d+\]$/.test(key)) continue;
              const link = addressOf(text(key));
              if (link && new URL(link).origin === new URL(from).origin) queue.push(link);
            }
          }
          if (!named) {
            const at = res.data.brand.findIndex((_, i) => text(`brand[${i}].field`) === 'Name');
            if (at >= 0) {
              named = text(`brand[${at}].value`);
              change({ company: named });
            }
          }
          const fresh: FirstFact[] = [];
          for (const [i, { topic }] of res.data.facts.entries()) {
            const title = text(`facts[${i}].title`);
            const body = text(`facts[${i}].body`);
            const key = await keyOf(JSON.stringify([title, body]));
            if (keys.has(key)) continue;
            keys.add(key);
            fresh.push({ key, topic, title, body, source, keep: true });
          }
          if (controller.signal.aborted) break;
          if (fresh.length) {
            found += fresh.length;
            change((old) => ({ facts: [...old.facts, ...fresh] }));
            // Each topic is said once, however many pages have some of it.
            const news = fresh.filter(({ topic }) => !announced.has(topic));
            for (const { topic } of news) announced.add(topic);
            if (news.length) tell(`Found ${topicsSaid(news)}.`);
          }
        } catch (caught) {
          if (controller.signal.aborted) break;
          if (page === from) throw caught;
          skipped++;
        } finally {
          clearTimeout(timer);
          controller.signal.removeEventListener('abort', abort);
        }
      }
      if (controller.signal.aborted) {
        setLines((old) => [...old, 'Stopped. What was found so far is below.']);
      } else if (found === 0) {
        tell('I found nothing a caller would ask about. Tell me in a few words instead.');
        setWithout(true);
      } else {
        tell(
          `That is ${found} ${found === 1 ? 'fact' : 'facts'}${skipped ? `, and ${skipped} pages I could not open` : ''}. Untick anything callers should not hear, then meet your receptionist.`,
        );
      }
    } catch (caught) {
      setError(failure(caught));
      setLines((old) => [...old, 'I could not read that. Check the address, or tell me in a few words instead.']);
    } finally {
      setBusy(false);
    }
  }

  const fromAddress = (withVoice: boolean) => {
    const url = addressOf(address);
    if (url === null) {
      setError('Type a web address such as example.com, or choose "I have no website".');
      return;
    }
    void read(url, hostOf(url), withVoice);
  };
  const fromWords = (withVoice: boolean) => {
    if (name.trim() === '' || about.trim() === '') {
      setError('Give the name and a few words about what you do.');
      return;
    }
    void read({ name: `${name.trim()}.txt`, text: about.trim() }, 'what you wrote', withVoice, name.trim());
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    without ? fromWords(listen) : fromAddress(listen);
  };
  const toggle = (key: string) =>
    change((old) => ({ facts: old.facts.map((fact) => (fact.key === key ? { ...fact, keep: !fact.keep } : fact)) }));

  const keepAll = (topic: string, keep: boolean) =>
    change((old) => ({ facts: old.facts.map((fact) => (fact.topic === topic ? { ...fact, keep } : fact)) }));

  const personal = isPersonal(state.company);
  /** The company's part of the page, put aside while Personal is chosen and back as it was (PANT-4260). */
  const aside = useRef<{ company: string; facts: FirstFact[]; site: string } | null>(null);
  const choose = (whom: string) => {
    if (isPersonal(whom)) {
      if (!personal) {
        stop.current?.abort();
        spoken.hush();
        aside.current = { company: state.company, facts: state.facts, site: state.site };
        change({ company: whom, facts: [], site: '' });
        setLines([]);
        setError(null);
      } else change({ company: whom });
    } else if (personal) change(aside.current ?? { company: '' });
  };
  const kept = state.facts.filter((fact) => fact.keep).length;
  return (
    <section aria-labelledby="company-title" className="first-place">
      <h2 id="company-title">{personal ? 'For you' : 'Your company'}</h2>
      <WhomField value={state.company} onChange={choose} companyLabel={null} />
      {personal ? null : (
        <p>Cardea reads your website and tells you what it found. Nothing is made until you say so.</p>
      )}
      {personal ? null : (
        <form className="first-ask" onSubmit={submit} aria-label="Where to read about your company">
          {without ? (
            <>
              <label>
                Company name
                <input
                  className="field"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  autoComplete="organization"
                />
              </label>
              <label>
                What you do, your hours and your prices, in a few words
                <textarea className="field" rows={4} value={about} onChange={(event) => setAbout(event.target.value)} />
              </label>
            </>
          ) : (
            <label>
              Your web address
              <input
                className="field"
                value={address}
                onChange={(event) => setAddress(event.target.value)}
                inputMode="url"
                autoComplete="url"
                placeholder="example.com"
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? 'company-problem' : undefined}
                spellCheck={false}
              />
            </label>
          )}
          <div className="first-actions">
            <Button type="submit" className="btn-call" disabled={busy}>
              {without ? READ_WORDS : READ_SITE}
            </Button>
            <label className="first-aloud">
              <input type="checkbox" checked={listen} onChange={(event) => setListen(event.target.checked)} />
              {READ_ALOUD}
            </label>
          </div>
          <div className="first-actions">
            <button type="button" className="btn btn-quiet" onClick={() => setWithout(!without)}>
              {without ? 'I have a website' : NO_WEBSITE}
            </button>
            <button
              type="button"
              className="btn btn-quiet"
              disabled={busy}
              onClick={() => void read({ name: DEMO_FILE, text: DEMO_PAGE }, 'the demo company', false, DEMO_NAME)}
            >
              {TRY_DEMO}
            </button>
          </div>
        </form>
      )}
      {error ? (
        <StatusLine tone="bad" id="company-problem">
          {error}
        </StatusLine>
      ) : null}
      {lines.length ? (
        <div className="first-said card">
          <h3 className="small">Cardea</h3>
          <ol aria-live="polite" aria-label="What Cardea says">
            {lines.map((line, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the lines only grow
              <li key={i}>{line}</li>
            ))}
          </ol>
          <div className="first-actions">
            {busy ? (
              <Button variant="secondary" onClick={() => stop.current?.abort()}>
                Stop reading
              </Button>
            ) : null}
            {aloud ? (
              <Button
                variant="secondary"
                onClick={() => {
                  voice.current = false;
                  setAloud(false);
                  spoken.hush();
                }}
              >
                Quiet
              </Button>
            ) : null}
            {busy ? (
              <span className="small muted reading-pages">
                {pages} {pages === 1 ? 'page' : 'pages'} read
                <span className="reading-line" aria-hidden="true">
                  <i style={{ transform: `scaleX(${Math.min(1, pages / PAGE_LIMIT)})` }} />
                </span>
              </span>
            ) : null}
          </div>
        </div>
      ) : null}
      {state.facts.length ? (
        <>
          <label className="first-name">
            Company name as callers hear it
            <input
              className="field"
              value={state.company}
              onChange={(event) => change({ company: event.target.value })}
            />
          </label>
          <h3>What I found</h3>
          <p className="small muted">
            Untick anything callers should not hear. Nothing is public until you approve it.
          </p>
          {topicsOf(state.facts).map(({ topic, facts }) => {
            const ticked = facts.filter((fact) => fact.keep).length;
            return (
              <details key={topic} className="card first-topic" open={state.facts.length <= FEW_FACTS}>
                <summary>
                  <strong>{TOPIC_WORDS[topic] ?? topic}</strong>{' '}
                  <span className="small muted">
                    {ticked === facts.length ? ticked : `${ticked} of ${facts.length}`}
                  </span>
                </summary>
                <UntrustedCard mark="From what was read">
                  <ul className="first-facts">
                    {facts.map((fact) => (
                      <li key={fact.key}>
                        <label className="first-keep">
                          <input type="checkbox" checked={fact.keep} onChange={() => toggle(fact.key)} />
                          <span className="sr-only">Keep {fact.title}</span>
                        </label>
                        <div>
                          <strong>
                            <UntrustedText source="party" label="Fact" said="" text={fact.title || 'Fact'} bare />
                          </strong>
                          <span>
                            <UntrustedText source="party" label="What it says" said="" text={fact.body} bare />
                          </span>
                          <span className="small muted">
                            <UntrustedText source="party" label="Page" said="" text={pathOf(fact.source)} bare />
                          </span>
                        </div>
                      </li>
                    ))}
                  </ul>
                </UntrustedCard>
                <button type="button" className="btn btn-quiet" onClick={() => keepAll(topic, ticked === 0)}>
                  {ticked === 0 ? 'Tick all of these' : 'Untick all of these'}
                </button>
              </details>
            );
          })}
        </>
      ) : null}
      {!busy && (kept > 0 || state.company.trim()) ? (
        <div className="stay-bar">
          <Link href={RECEPTIONIST_PATH} className="btn btn-primary">
            Next: your receptionist
          </Link>
          {state.facts.length ? (
            <span className="small muted">
              {kept} of {state.facts.length} facts ticked
            </span>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
