// Greetings (PANT-3657): the lines an assistant varies between when it answers. Each line and each kind has a switch;
// ideas in its own manner come from the model and are kept only when somebody adds them and saves. The whole list is one
// approval of its own, so saving anything else on the page never touches it. Each line says where it is said: on the
// phone, in meetings or both (PANT-3754); one written for the phone is never said in a meeting.
//
// The lines and the ideas are other people's text: drawn as text only.
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { OperationError } from '../api/client';
import { type GreetingKind, type GreetingUse, untrustedAt } from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { Loading } from '../components/Loading';
import { StatusLine } from '../components/StatusLine';
import { heard } from './FirstWordsPart';
import { Fold, useUnsaved } from './Fold';

export const GREETING_MAX = 220;

interface Line {
  kind: GreetingKind;
  text: string;
  on: boolean;
  use: GreetingUse;
}
interface List {
  lines: Line[];
  off: GreetingKind[];
}
type Idea = Pick<Line, 'kind' | 'text'>;

const KINDS: readonly { kind: GreetingKind; title: string; about: string; own: string }[] = [
  { kind: 'hello', title: 'Hello', about: 'Every greeting starts with one of these.', own: 'Hi, {name} here.' },
  { kind: 'extra', title: 'Something extra', about: 'It may say one of these next.', own: 'Good to hear a voice.' },
  {
    kind: 'asks_who',
    title: 'Asks who is calling',
    about: 'It ends with one of these for people outside.',
    own: 'Who am I speaking with?',
  },
  {
    kind: 'offers_help',
    title: 'Offers help',
    about: 'It ends with one of these for your team.',
    own: 'What do you need?',
  },
];

const USES: readonly { use: GreetingUse; title: string }[] = [
  { use: 'phone', title: 'On the phone' },
  { use: 'meeting', title: 'In meetings' },
  { use: 'both', title: 'Both' },
];

const same = (a: List, b: List) => JSON.stringify(a) === JSON.stringify(b);
const inOrder = (off: readonly GreetingKind[]) => KINDS.map(({ kind }) => kind).filter((kind) => off.includes(kind));

/** What somebody typed, on one line; a hello that says the assistant's own name gets {name} in its place. */
export function typedLine(kind: GreetingKind, text: string, name: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  if (kind !== 'hello' || line.includes('{name}') || name === '') return line;
  const at = line.toLowerCase().indexOf(name.toLowerCase());
  return at < 0 ? line : `${line.slice(0, at)}{name}${line.slice(at + name.length)}`;
}

/** One whole phone greeting from the first lines that are on, for the example; '' when no hello is on. */
export function exampleOf({ lines, off }: List, inside: boolean): string {
  const first = (kind: GreetingKind) =>
    lines.find((one) => one.kind === kind && one.on && one.use !== 'meeting' && !off.includes(kind))?.text;
  const hello = first('hello');
  if (hello === undefined) return '';
  return [hello, first('extra'), first(inside ? 'offers_help' : 'asks_who')].filter(Boolean).join(' ');
}

export function GreetingsPart({
  assistant,
  slug,
  name,
  inside,
  audiences,
  hear,
}: {
  assistant: string;
  /** The receptionist it is tried in, for the name of the business. */
  slug: string;
  name: string;
  inside: boolean;
  /** Whom it answers now; a question for the others waits until it does. */
  audiences: readonly string[];
  hear?: { at: string | null; state: string; play(key: string, text: string): void } | undefined;
}) {
  const { client } = useServices();
  const [stored, setStored] = useState<List>();
  const [list, setList] = useState<List>({ lines: [], off: [] });
  const [company, setCompany] = useState('');
  const [ideas, setIdeas] = useState<Idea[]>([]);
  const [said, setSaid] = useState<string>();
  const [asking, setAsking] = useState(false);
  const [approval, setApproval] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState<string>();
  const dirty = stored !== undefined && !same(list, stored);
  useUnsaved('greetings', dirty);

  const load = useCallback(async () => {
    try {
      const [shown, rows] = await Promise.all([
        client.call('assistants.greetings.show', { assistant }),
        client.call('receptionist.list', {}),
      ]);
      if (shown.kind !== 'done') return;
      const now: List = {
        lines: shown.data.lines.map(({ kind, on, use }, i) => ({
          kind,
          text: untrustedAt(shown.untrusted, `lines[${i}].text`)?.text ?? '',
          on,
          use: use ?? 'phone',
        })),
        off: inOrder(shown.data.off),
      };
      setStored(now);
      setList(now);
      if (rows.kind === 'done') {
        const i = rows.data.receptionists.findIndex((one) => one.slug === slug);
        setCompany(untrustedAt(rows.untrusted, `receptionists[${i}].brand`)?.text ?? slug);
      }
    } catch (error) {
      setProblem(error instanceof OperationError ? error.message : 'Could not read its greetings. Try again.');
    }
  }, [client, assistant, slug]);
  useEffect(() => void load(), [load]);

  const change = (next: (now: List) => List) => {
    setSaved(false);
    // What waits for a yes is the list as it was asked; a change starts a new question.
    setApproval(null);
    setProblem(undefined);
    setList(next);
  };
  const add = (kind: GreetingKind, text: string) =>
    change((now) =>
      now.lines.some((one) => one.kind === kind && one.text.toLowerCase() === text.toLowerCase())
        ? now
        : { ...now, lines: [...now.lines, { kind, text, on: true, use: 'phone' }] },
    );

  const suggest = async () => {
    setAsking(true);
    setProblem(undefined);
    setSaid(undefined);
    try {
      const result = await client.call('assistants.greetings.suggest', { assistant });
      if (result.kind !== 'done') return;
      const { ideas: found, in_its_manner: manner } = result.data;
      const fresh = found
        .map(({ kind }, i) => ({ kind, text: untrustedAt(result.untrusted, `ideas[${i}].text`)?.text ?? '' }))
        .filter((idea) => idea.text !== '');
      setIdeas(fresh);
      setSaid(
        fresh.length === 0
          ? 'No new ideas this time. Try again, or write your own.'
          : `${fresh.length} ideas are in the lists, marked as ideas. Add the ones you like.${
              manner ? '' : ' It has no manner of its own yet, so they are plain ones.'
            }`,
      );
    } catch (error) {
      setProblem(error instanceof OperationError ? error.message : 'Could not get ideas. Try again.');
    } finally {
      setAsking(false);
    }
  };

  const save = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      const result = await client.call('assistants.greetings.set', { assistant, ...list });
      if (result.kind === 'pending_approval') setApproval(result.approval.id);
      else done();
    } catch (error) {
      setProblem(error instanceof OperationError ? error.message : 'Could not save them. Try again.');
    } finally {
      setBusy(false);
    }
  };
  const done = () => {
    setApproval(null);
    setSaved(true);
    setStored(list);
  };

  const listen = (key: string, text: string) =>
    hear ? (
      <Button variant="quiet" aria-label={`Hear: ${text}`} onClick={() => hear.play(key, text)}>
        {hear.at === key && hear.state !== 'idle' ? 'Stop' : 'Hear it'}
      </Button>
    ) : null;

  const example = heard(exampleOf(list, inside), name, company);
  return (
    <Fold part="greetings" title="Greetings" now={example || 'its first words'}>
      <section className="custom-part" aria-labelledby="greetings-title">
        <header>
          <h2 id="greetings-title">Greetings</h2>
          <p className="muted">
            It mixes these, so somebody who calls twice does not hear the same greeting twice. With none, it says its
            first words. Each line says where it is said: a meeting hears only lines for meetings, and with none it says
            the meeting's opening line. Nothing changes until you press Save the greetings.
          </p>
        </header>
        {stored === undefined ? (
          problem ? null : (
            <Loading what="its greetings" />
          )
        ) : (
          <>
            <div className="greeting-example">
              {example ? (
                <>
                  <p>
                    <span className="small muted">For example</span>
                    <strong>{example}</strong>
                  </p>
                  {listen('greeting:example', example)}
                </>
              ) : (
                <p className="muted">
                  {list.lines.length === 0
                    ? 'No greetings yet. Ask for ideas, or write your own below.'
                    : 'No hello is on, so it says its first words.'}
                </p>
              )}
            </div>
            <div className="row">
              <Button variant="secondary" disabled={asking || approval !== null} onClick={() => void suggest()}>
                {asking ? 'Thinking of some...' : 'Suggest some'}
              </Button>
            </div>
            <p role="status" className="small muted" hidden={said === undefined}>
              {said}
            </p>
            {KINDS.map((one) => (
              <Kind
                key={one.kind}
                {...one}
                waits={
                  (one.kind === 'asks_who' && !audiences.includes('outside')) ||
                  (one.kind === 'offers_help' && !audiences.includes('inside'))
                }
                name={name}
                company={company}
                locked={approval !== null}
                lines={list.lines.filter((line) => line.kind === one.kind)}
                on={!list.off.includes(one.kind)}
                ideas={ideas.filter(
                  (idea) =>
                    idea.kind === one.kind &&
                    !list.lines.some((line) => line.kind === idea.kind && line.text === idea.text),
                )}
                listen={listen}
                onKind={(on) =>
                  change((now) => ({
                    ...now,
                    off: inOrder(on ? now.off.filter((kind) => kind !== one.kind) : [...now.off, one.kind]),
                  }))
                }
                onLine={(text, on) =>
                  change((now) => ({
                    ...now,
                    lines: now.lines.map((line) =>
                      line.kind === one.kind && line.text === text ? { ...line, on } : line,
                    ),
                  }))
                }
                onUse={(text, use) =>
                  change((now) => ({
                    ...now,
                    lines: now.lines.map((line) =>
                      line.kind === one.kind && line.text === text ? { ...line, use } : line,
                    ),
                  }))
                }
                onRemove={(text) =>
                  change((now) => ({
                    ...now,
                    lines: now.lines.filter((line) => line.kind !== one.kind || line.text !== text),
                  }))
                }
                onAdd={(text) => add(one.kind, text)}
              />
            ))}
          </>
        )}
        <p className="small muted">
          The talk on this page still opens with its first words. To have it say first that it is an automated
          assistant, choose that under First words and leave this list empty.
        </p>
        {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
        {approval ? (
          <ApproveHere id={approval} label="greetings" onApproved={done} onRefused={() => setApproval(null)} />
        ) : dirty ? (
          <div className="row">
            <span className="small muted">Not saved yet: nothing changes until you save.</span>
            <Button disabled={busy} onClick={() => void save()}>
              {busy ? 'Saving...' : 'Save the greetings'}
            </Button>
            <Button variant="quiet" disabled={busy} onClick={() => stored && change(() => stored)}>
              Undo changes
            </Button>
          </div>
        ) : saved ? (
          <StatusLine tone="ok">Saved. The next call or meeting hears one of these.</StatusLine>
        ) : null}
      </section>
    </Fold>
  );
}

function Kind({
  kind,
  title,
  about,
  own,
  waits,
  name,
  company,
  locked,
  lines,
  on,
  ideas,
  listen,
  onKind,
  onLine,
  onUse,
  onRemove,
  onAdd,
}: (typeof KINDS)[number] & {
  waits: boolean;
  name: string;
  company: string;
  locked: boolean;
  lines: Line[];
  on: boolean;
  ideas: Idea[];
  listen(key: string, text: string): ReactNode;
  onKind(on: boolean): void;
  onLine(text: string, on: boolean): void;
  onUse(text: string, use: GreetingUse): void;
  onRemove(text: string): void;
  onAdd(text: string): void;
}) {
  const [typed, setTyped] = useState('');
  const line = typedLine(kind, typed, name);
  const nameless = kind === 'hello' && line !== '' && !line.includes('{name}');
  const words = (text: string) => heard(text, name, company);
  return (
    <fieldset className="greeting-kind" disabled={locked}>
      <legend>{title}</legend>
      <p className="small muted">
        {about}
        {waits ? ` It does not answer ${kind === 'asks_who' ? 'people outside' : 'your team'} now, so these wait.` : ''}
      </p>
      {lines.length > 0 ? (
        <label className="custom-switch">
          <input type="checkbox" checked={on} onChange={(event) => onKind(event.target.checked)} />
          <span>Use these lines</span>
        </label>
      ) : null}
      <ul className="greeting-lines" data-off={on ? undefined : 'yes'}>
        {lines.map(({ text, on: used, use }) => (
          <li className="first-words-row" key={text}>
            <label className="choice">
              <input type="checkbox" checked={used} onChange={(event) => onLine(text, event.target.checked)} />
              <span>{words(text)}</span>
            </label>
            <select
              className="field greeting-use"
              aria-label={`Where it is said: ${words(text)}`}
              value={use}
              onChange={(event) => onUse(text, event.target.value as GreetingUse)}
            >
              {USES.map((one) => (
                <option key={one.use} value={one.use}>
                  {one.title}
                </option>
              ))}
            </select>
            {listen(`greeting:${kind}:${text}`, words(text))}
            <Button variant="quiet" aria-label={`Remove: ${words(text)}`} onClick={() => onRemove(text)}>
              Remove
            </Button>
          </li>
        ))}
        {ideas.map(({ text }) => (
          <li className="first-words-row" key={`idea:${text}`}>
            <span className="greeting-idea">
              <span className="small muted">Idea</span> {words(text)}
            </span>
            {listen(`idea:${kind}:${text}`, words(text))}
            <Button variant="quiet" aria-label={`Add: ${words(text)}`} onClick={() => onAdd(text)}>
              Add
            </Button>
          </li>
        ))}
      </ul>
      <div className="greeting-own">
        <input
          className="field"
          type="text"
          aria-label={`Your own line, ${title.toLowerCase()}`}
          maxLength={GREETING_MAX}
          placeholder={words(own)}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
        <Button
          variant="quiet"
          aria-label={`Add your own line, ${title.toLowerCase()}`}
          disabled={line === '' || nameless}
          onClick={() => {
            onAdd(line);
            setTyped('');
          }}
        >
          Add
        </Button>
      </div>
      {nameless ? (
        <p className="small muted">
          A hello says its name: write {name} or <code>{'{name}'}</code>.
        </p>
      ) : null}
    </fieldset>
  );
}
