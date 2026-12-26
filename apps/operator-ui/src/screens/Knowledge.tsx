import { useEffect, useRef, useState } from 'react';
import { ApproveHere } from '../app/ApproveHere';
import { useSelection, useServices } from '../app/services';
import { Button } from '../components/Button';
import { UntrustedText } from '../components/UntrustedText';
import { TalkWith } from './Talk';

const groups: Record<string, string[]> = {
  Company: ['company', 'audience', 'start'],
  Services: ['offer'],
  Prices: ['price'],
  Questions: ['question'],
  'Hours and contact': ['hours', 'contact'],
  People: ['people'],
  Policies: ['policies'],
};
type Fact = { topic: string; title: string; body: string; source: string; key: string; keep: boolean };
type Brand = { field: string; value: string };
type FileText = { name: string; text: string };

async function fingerprint(text: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
export function Knowledge() {
  const { slug } = useSelection();
  return slug ? <Review key={slug} slug={slug} /> : <p>Choose a receptionist to give it knowledge.</p>;
}
function Review({ slug }: { slug: string }) {
  const { client } = useServices();
  const prefix = `knowledge-${slug}`;
  const [address, setAddress] = useState('');
  const [open, setOpen] = useState(false);
  const [paste, setPaste] = useState('');
  const [rows, setRows] = useState<Fact[]>([]);
  const [brand, setBrand] = useState<Brand[]>([]);
  const [saved, setSaved] = useState<Brand[]>(() => JSON.parse(localStorage.getItem(`${prefix}-look`) ?? '[]'));
  const [seen, setSeen] = useState<Record<string, string>>(() =>
    JSON.parse(localStorage.getItem(`${prefix}-seen`) ?? '{}'),
  );
  const [pages, setPages] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [desks, setDesks] = useState([slug]);
  const [targets, setTargets] = useState([slug]);
  const [answering, setAnswering] = useState(false);
  const [pending, setPending] = useState('');
  const [talk, setTalk] = useState('');
  const stop = useRef<AbortController | null>(null);
  useEffect(() => {
    client
      .call('receptionist.list', {})
      .then((res) => {
        if (res.kind === 'done') setDesks(res.data.receptionists.map((d) => d.slug));
      })
      .catch(() => setMessage('Could not list receptionists.'));
    return () => stop.current?.abort();
  }, [client]);

  async function scan(input: string | FileText) {
    const controller = new AbortController();
    stop.current = controller;
    setBusy(true);
    setOpen(true);
    setPages([]);
    setMessage('');
    const queue = new Set([input]);
    const visited = new Set<string>();
    let failed = 0;
    try {
      for (const from of queue) {
        if (visited.size >= 40 || controller.signal.aborted) break;
        if (typeof from === 'string' && visited.has(from)) continue;
        visited.add(typeof from === 'string' ? from : from.name);
        try {
          const res = await client.call(
            'knowledge.scan',
            { from, linked: from !== input },
            { signal: controller.signal },
          );
          if (res.kind !== 'done' || controller.signal.aborted) break;
          const read = (key: string) => res.untrusted[key]?.text ?? '';
          const source = read('source');
          if (typeof input === 'string') visited.add(source);
          setPages((old) => [...old, source]);
          for (const key of Object.keys(res.untrusted)) {
            if (
              /^links\[\d+\]$/.test(key) &&
              typeof input === 'string' &&
              new URL(read(key)).origin === new URL(input).origin
            )
              queue.add(read(key));
          }
          const additions = await Promise.all(
            res.data.facts.map(async ({ topic }, i) => {
              const title = read(`facts[${i}].title`),
                body = read(`facts[${i}].body`);
              return {
                key: await fingerprint(JSON.stringify([source, title, body])),
                topic,
                title,
                body,
                source,
                keep: false,
              };
            }),
          );
          setRows((old) => [
            ...old,
            ...additions.filter((f) => !seen[f.key] && !old.some((prev) => prev.key === f.key)),
          ]);
          const choices = res.data.brand.map((_, i) => ({
            field: read(`brand[${i}].field`),
            value: read(`brand[${i}].value`),
          }));
          setBrand((old) => [
            ...old,
            ...choices.filter((b) => ![...saved, ...old].some((prev) => prev.value === b.value)),
          ]);
        } catch (error) {
          if (controller.signal.aborted) break;
          if (from === input) throw error;
          failed++;
        }
      }
      setMessage(
        controller.signal.aborted
          ? 'Stopped.'
          : failed
            ? `${failed} pages could not be read.`
            : 'Review new or changed facts below.',
      );
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }
  function edit(key: string, patch: Partial<Fact>) {
    setRows((old) => old.map((f) => (f.key === key ? { ...f, ...patch } : f)));
  }
  const kept = rows.filter((f) => f.keep);
  async function request() {
    setBusy(true);
    try {
      const res = await client.call('knowledge.publish', {
        review: { targets, answering, facts: kept.map(({ title, body, topic }) => ({ title, text: body, topic })) },
      });
      if (res.kind === 'pending_approval') setPending(res.approval.id);
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }
  function finish() {
    const history = { ...seen };
    for (const f of rows) history[f.key] = f.keep ? f.topic : 'dropped';
    localStorage.setItem(`${prefix}-seen`, JSON.stringify(history));
    setSeen(history);
    setRows([]);
    setPending('');
    setMessage('Approved. The kept facts are public.');
  }
  const known = (topic: string) => rows.some((f) => f.topic === topic) || Object.values(seen).includes(topic);
  const gaps = [
    ['r', 'Who may reach you?'],
    ...(known('price') ? [] : [['p', 'Which prices may callers hear?']]),
    ...(known('hours') ? [] : [['h', 'What are your hours?']]),
    ['n', 'What must a receptionist never say?'],
  ];
  async function ended() {
    setTalk('');
    try {
      const res = await client.call('intake.show', { slug, name: talk });
      if (res.kind !== 'done') return;
      res.data.answers.forEach(({ item }, i) => {
        if (item !== 'hours' && item !== 'may_say') return;
        const body = res.untrusted[`answers[${i}].value`]?.text;
        if (body)
          setRows((old) => [
            ...old,
            {
              source: 'Interview',
              title: item === 'hours' ? 'Hours' : 'Prices',
              topic: item === 'hours' ? 'hours' : 'price',
              body,
              key: crypto.randomUUID(),
              keep: false,
            },
          ]);
      });
    } catch (error) {
      setMessage(String(error));
    }
  }
  const colour = saved.find((b) => b.field === 'Colour')?.value;
  return (
    <section className="stack">
      <h1 style={colour && /^#[a-f0-9]{6}$/i.test(colour) ? { borderBottom: `4px solid ${colour}` } : {}}>Knowledge</h1>
      {saved.map((b) => (
        <UntrustedText key={b.field} source="operator" label={b.field} text={b.value} />
      ))}
      {message && <p role="status">{message}</p>}
      {pending ? (
        <ApproveHere id={pending} onApproved={finish} onRefused={() => setPending('')} />
      ) : (
        <>
          <form
            className="row wrap"
            onSubmit={(e) => {
              e.preventDefault();
              void scan(/^https?:/i.test(address) ? address : `https://${address}`);
            }}
          >
            <label>
              Web address{' '}
              <input
                required
                value={address}
                placeholder="example.org"
                onChange={(e) => setAddress(e.target.value.trim())}
              />
            </label>
            <Button type="submit" disabled={busy}>
              Read website
            </Button>
            <Button variant="secondary" onClick={() => setOpen(true)}>
              I have no website
            </Button>
            {busy && (
              <Button variant="quiet" onClick={() => stop.current?.abort()}>
                Stop
              </Button>
            )}
          </form>
          {pages.length > 0 && (
            <details>
              <summary aria-live="polite">{pages.length} pages read</summary>
              {pages.map((page) => (
                <UntrustedText key={page} source="party" text={page} label="Page" />
              ))}
            </details>
          )}
          {open && (
            <>
              <details>
                <summary>Add a file or paste text</summary>
                <input
                  type="file"
                  aria-label="Text file"
                  accept=".txt,.md,.html"
                  disabled={busy}
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (file && file.size > 2000000) {
                      setMessage('Choose a text file up to 2 MB.');
                      return;
                    }
                    if (file) await scan({ name: file.name, text: await file.text() });
                  }}
                />
                <textarea aria-label="Company text" value={paste} onChange={(e) => setPaste(e.target.value)} />
                <Button disabled={busy || !paste.trim()} onClick={() => scan({ name: 'Pasted text', text: paste })}>
                  Read text
                </Button>
              </details>
              <Button
                variant="secondary"
                onClick={() =>
                  setRows((old) => [
                    ...old,
                    { key: crypto.randomUUID(), source: 'By hand', topic: 'company', title: '', body: '', keep: false },
                  ])
                }
              >
                Add an entry
              </Button>
              {brand.length > 0 && (
                <section>
                  <h2>Appearance on this browser</h2>
                  {brand.map((b) => (
                    <div className="row wrap" key={b.value}>
                      <UntrustedText source="party" text={b.value} label={b.field} />
                      <Button
                        variant="secondary"
                        onClick={() => {
                          const next = [...saved.filter((one) => one.field !== b.field), b];
                          localStorage.setItem(`${prefix}-look`, JSON.stringify(next));
                          setSaved(next);
                          setBrand(brand.filter((one) => one !== b));
                        }}
                      >
                        Keep for this screen
                      </Button>
                    </div>
                  ))}
                </section>
              )}
              {Object.entries(groups).map(([name, topics]) => {
                const list = rows.filter((f) => topics.includes(f.topic));
                return (
                  list.length > 0 && (
                    <section key={name} className="stack">
                      <h2>{name}</h2>
                      {list.map((f) => (
                        <fieldset className="stack" key={f.key}>
                          <UntrustedText label="Source" text={f.source} source="party" />
                          <label>
                            Group{' '}
                            <select value={f.topic} onChange={(event) => edit(f.key, { topic: event.target.value })}>
                              {Object.entries(groups).flatMap(([group, values]) =>
                                values.map((topic) => (
                                  <option key={topic} value={topic}>
                                    {values.length === 1 ? group : `${group} / ${topic}`}
                                  </option>
                                )),
                              )}
                            </select>
                          </label>
                          <label>
                            Title{' '}
                            <input
                              maxLength={120}
                              value={f.title}
                              onChange={(e) => edit(f.key, { title: e.target.value })}
                            />
                          </label>
                          <label>
                            Fact{' '}
                            <textarea
                              maxLength={600}
                              value={f.body}
                              onChange={(e) => edit(f.key, { body: e.target.value })}
                            />
                          </label>
                          <label>
                            <input
                              type="checkbox"
                              checked={f.keep}
                              onChange={(e) => edit(f.key, { keep: e.target.checked })}
                            />{' '}
                            Keep for callers
                          </label>
                          <Button
                            variant="quiet"
                            onClick={() => {
                              const history = { ...seen, [f.key]: 'dropped' };
                              localStorage.setItem(`${prefix}-seen`, JSON.stringify(history));
                              setSeen(history);
                              setRows((old) => old.filter((row) => row.key !== f.key));
                            }}
                          >
                            Drop
                          </Button>
                        </fieldset>
                      ))}
                    </section>
                  )
                );
              })}
              {rows.length > 0 && (
                <section className="stack">
                  <h2>Publish public facts</h2>
                  <p>Unchecked facts will be dropped. Anyone who can read public knowledge may hear the kept facts.</p>
                  {desks.map((d) => (
                    <label key={d}>
                      <input
                        type="checkbox"
                        checked={targets.includes(d)}
                        onChange={(e) =>
                          setTargets(e.target.checked ? [...targets, d] : targets.filter((t) => t !== d))
                        }
                      />{' '}
                      {d}
                    </label>
                  ))}
                  <label>
                    <input type="checkbox" checked={answering} onChange={(e) => setAnswering(e.target.checked)} />{' '}
                    Switch on answering for selected receptionists
                  </label>
                  <Button
                    disabled={
                      busy || !targets.length || !kept.length || kept.some((f) => !f.title.trim() || !f.body.trim())
                    }
                    onClick={request}
                  >
                    Review {kept.length} for approval
                  </Button>
                </section>
              )}
              <section>
                <h2>What I could not find</h2>
                <ul>
                  {gaps.map(([id, label]) => (
                    <li key={id}>{label}</li>
                  ))}
                </ul>
                {talk ? (
                  <TalkWith slug={slug} interview={talk} onEnded={ended} />
                ) : (
                  <Button
                    disabled={busy}
                    onClick={() => setTalk(`gaps-${gaps.map((g) => g[0]).join('')}-${Date.now()}`)}
                  >
                    Talk through the gaps
                  </Button>
                )}
              </section>
            </>
          )}
        </>
      )}
    </section>
  );
}
