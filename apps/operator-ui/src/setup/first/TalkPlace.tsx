// "Talk" (PANT-3527): makes the receptionist drafted on the place before (setup.chat.finish), asks for what it should
// know (knowledge.publish) and for the three direct answers in its playbook (settings.set persona.playbook), each an
// approval decided here, and then lets you talk to it on the same page. Beside the talk: another voice, another
// assistant and "Not like that", which adds what to do instead to the playbook, again as an approval.
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { type CallResult, OperationError } from '../../api/client';
import type { SetupChat } from '../../api/operations';
import { ApproveHere } from '../../app/ApproveHere';
import { useSelection, useServices } from '../../app/services';
import { Button } from '../../components/Button';
import { StatusLine } from '../../components/StatusLine';
import { customizeRolePath } from '../../customize/paths';
import { TalkWith } from '../../screens/Talk';
import { approvalId } from '../Created';
import { ModelKeyStep } from '../ModelKeyStep';
import { type ChatView, viewOf } from '../view';
import { copyOf, FIRST_NAME } from './draft';
import { CONNECT_PATH, NEXT_ONE, RECEPTIONIST_PATH, rulesLine, useFirst } from './state';

export const NOT_LIKE_THAT = 'Not like that';
export const ANOTHER_VOICE = 'Another voice';
export const ANOTHER_ASSISTANT = 'Another assistant';
/** persona.playbook holds one line of at most this many characters. */
const PLAYBOOK_MAX = 2000;

/** What each approval of this place settles. */
const DONE = { publish: 'published', rules: 'rules', opening: 'opened' } as const;

const failure = (error: unknown) =>
  error instanceof OperationError ? error.message : 'Cardea could not be reached. Try again.';

export function TalkPlace() {
  const { client } = useServices();
  const { select } = useSelection();
  const { state, change } = useFirst();
  const [, go] = useLocation();
  const [chat, setChat] = useState<ChatView | null>(null);
  const [nobody, setNobody] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [instead, setInstead] = useState('');
  const [insteadWait, setInsteadWait] = useState('');
  const asked = useRef(false);

  const run = useCallback(async (work: () => Promise<CallResult<SetupChat>>) => {
    setBusy(true);
    try {
      const res = await work();
      if (res.kind === 'done') setChat(viewOf(res.data, res.untrusted));
      setError(null);
    } catch (caught) {
      setError(failure(caught));
    } finally {
      setBusy(false);
    }
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the chat is opened once; what it holds is written back
  useEffect(() => {
    client
      .call('setup.chat.show', state.chat ? { chat_id: state.chat } : {})
      .then((res) => {
        if (res.kind !== 'done') return;
        const view = viewOf(res.data, res.untrusted);
        setChat(view);
        if (view.id !== state.chat) change({ chat: view.id });
      })
      .catch((caught) => {
        // Nothing drafted yet, or the draft is gone: the place says where to begin.
        if (caught instanceof OperationError && caught.code === 'invalid_input') setNobody(true);
        else setError(failure(caught));
      });
  }, [client]);

  const role = chat?.made.find((one) => one.what === 'role' && (one.state === 'made' || one.state === 'partly'));
  const slug = role?.slug ?? '';
  useEffect(() => {
    // Another one than before: its rules and first words are still to be asked for.
    if (!slug || slug === state.slug) return;
    change({ ...(state.slug ? NEXT_ONE : {}), slug });
    // The one just made is the one the rest of the app shows next.
    select(slug);
  }, [slug, state.slug, change, select]);

  /** One more line at the end of the playbook; an approval when the browser asks. */
  const addToPlaybook = useCallback(
    async (line: string): Promise<string | null> => {
      const shown = await client.call('settings.show', { slug });
      const old =
        shown.kind === 'done' ? shown.data.settings.find((one) => one.setting === 'persona.playbook') : undefined;
      const before = typeof old?.value === 'string' ? old.value.trim() : '';
      const value = (before ? `${before} | ${line}` : line).slice(0, PLAYBOOK_MAX);
      const res = await client.call('settings.set', { slug, key: 'persona.playbook', value });
      return res.kind === 'pending_approval' ? res.approval.id : null;
    },
    [client, slug],
  );

  // Once it is made: what it should know and the three answers are asked for, once.
  useEffect(() => {
    if (!slug || slug !== state.slug || asked.current) return;
    asked.current = true;
    const kept = state.facts.filter((fact) => fact.keep);
    const line = rulesLine(state);
    (async () => {
      if (kept.length && !state.published && !state.waits.publish) {
        const res = await client.call('knowledge.publish', {
          review: {
            targets: [slug],
            answering: false,
            facts: kept.map(({ title, body, topic }) => ({
              title: title.slice(0, 120),
              text: body.slice(0, 600),
              topic,
            })),
          },
        });
        if (res.kind === 'pending_approval') change((old) => ({ waits: { ...old.waits, publish: res.approval.id } }));
        else change({ published: true });
      }
      if (line && !state.rules && !state.waits.rules) {
        const id = await addToPlaybook(line);
        if (id) change((old) => ({ waits: { ...old.waits, rules: id } }));
        else change({ rules: true });
      }
      if (state.opening && !state.opened && !state.waits.opening) {
        const res = await client.call('settings.set', { slug, key: 'calls.opening_line', value: state.opening });
        if (res.kind === 'pending_approval') change((old) => ({ waits: { ...old.waits, opening: res.approval.id } }));
        else change({ opened: true });
      }
    })().catch((caught) => setError(failure(caught)));
  }, [slug, client, state, change, addToPlaybook]);

  const begin = (
    <section aria-labelledby="talk-title" className="first-place">
      <h2 id="talk-title">Talk</h2>
      <p>
        There is nobody to talk to yet. <Link href={RECEPTIONIST_PATH}>Draft your receptionist first</Link>.
      </p>
    </section>
  );
  if (nobody) return begin;
  if (chat === null) {
    return error ? <StatusLine tone="bad">{error}</StatusLine> : <p className="muted">Opening your receptionist...</p>;
  }
  const assistant = chat.assistants[0];
  const name = assistant?.name?.text ?? FIRST_NAME;
  if (!assistant && chat.made.length === 0) {
    return begin;
  }
  const waiting = chat.made.filter((one) => one.state === 'waiting' && one.approve);
  const decided = (what: keyof typeof DONE, approved: boolean) =>
    change((old) => {
      const waits = { ...old.waits };
      delete waits[what];
      return { waits, ...(approved ? { [DONE[what]]: true } : {}) };
    });
  const finish = () => void run(() => client.call('setup.chat.finish', { chat_id: chat.id }));
  const another = async () => {
    setBusy(true);
    try {
      const next = await copyOf(client, chat, { another: true });
      if (!next) return;
      change({ ...NEXT_ONE, chat: next.id });
      go(RECEPTIONIST_PATH);
    } catch (caught) {
      setError(failure(caught));
    } finally {
      setBusy(false);
    }
  };
  const notLikeThat = async (event: FormEvent) => {
    event.preventDefault();
    const words = instead.replace(/\s+/g, ' ').trim();
    if (!words || !slug) return;
    try {
      const id = await addToPlaybook(`Instead: ${words}`);
      setInstead('');
      if (id) setInsteadWait(id);
    } catch (caught) {
      setError(failure(caught));
    }
  };

  return (
    <section aria-labelledby="talk-title" className="first-place">
      <h2 id="talk-title">Talk to {name}</h2>
      {error ? <StatusLine tone="bad">{error}</StatusLine> : null}
      {!slug ? (
        chat.model.ready ? (
          <div className="card">
            <p>
              Ready to make {name}. It answers nobody outside until you switch that on, so this talk is only you and{' '}
              {name}.
            </p>
            <Button className="btn-call" disabled={busy || waiting.length > 0} onClick={finish}>
              Make {name} and talk
            </Button>
          </div>
        ) : (
          <ModelKeyStep
            model={chat.model}
            busy={busy}
            onCheck={() => void run(() => client.call('setup.chat.show', { chat_id: chat.id }))}
          />
        )
      ) : null}
      {waiting.map((one) => (
        <ApproveHere
          key={one.id}
          id={approvalId(one.approve ?? '')}
          label={name}
          onApproved={finish}
          onRefused={finish}
        />
      ))}
      {state.waits.publish ? (
        <div className="card">
          <p>What {name} may tell callers about the company:</p>
          <ApproveHere
            id={state.waits.publish}
            label="What it knows"
            onApproved={() => decided('publish', true)}
            onRefused={() => decided('publish', false)}
          />
        </div>
      ) : null}
      {state.waits.rules ? (
        <div className="card">
          <p>Emergencies, private matters and what never to say:</p>
          <ApproveHere
            id={state.waits.rules}
            label="The three answers"
            onApproved={() => decided('rules', true)}
            onRefused={() => decided('rules', false)}
          />
        </div>
      ) : null}
      {state.waits.opening ? (
        <div className="card">
          <p>What {name} says first on a call:</p>
          <ApproveHere
            id={state.waits.opening}
            label="Its first words"
            onApproved={() => decided('opening', true)}
            onRefused={() => decided('opening', false)}
          />
        </div>
      ) : null}
      {slug ? (
        <div className="first-talk">
          <TalkWith slug={slug} name={name} embedded onEnded={() => change({ talked: true })} />
          <aside className="first-beside" aria-label="Change how it went">
            <Link href={customizeRolePath(slug, 'voice')} className="btn btn-secondary">
              {ANOTHER_VOICE}
            </Link>
            <Button variant="secondary" disabled={busy} onClick={() => void another()}>
              {ANOTHER_ASSISTANT}
            </Button>
            <form onSubmit={notLikeThat} className="first-instead">
              <label>
                {NOT_LIKE_THAT}: what should {name} do instead?
                <textarea
                  className="field"
                  rows={2}
                  value={instead}
                  onChange={(event) => setInstead(event.target.value)}
                />
              </label>
              <Button type="submit" variant="secondary" disabled={instead.trim() === ''}>
                Change it
              </Button>
            </form>
            {insteadWait ? (
              <ApproveHere
                id={insteadWait}
                label="The change"
                onApproved={() => setInsteadWait('')}
                onRefused={() => setInsteadWait('')}
              />
            ) : null}
          </aside>
        </div>
      ) : null}
      {slug ? (
        <Link href={CONNECT_PATH} className={state.talked ? 'btn btn-primary' : 'btn btn-secondary'}>
          Next: connect it
        </Link>
      ) : null}
    </section>
  );
}
