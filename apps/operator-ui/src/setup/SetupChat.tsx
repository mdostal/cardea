// "Tell me what you want" (PANT-3394): the setup chat with the plan it fills in beside it. The page holds nothing of
// its own: each answer of the setup.chat operations is the whole chat and the whole draft, so a reload goes on
// where it was. Create is `setup.chat.finish`; what it made comes back part by part (Created.tsx).
import { type FormEvent, useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { Link } from 'wouter';
import { type CallResult, OperationError } from '../api/client';
import type { SetupChat as ChatAnswer } from '../api/operations';
import { useSelection, useServices } from '../app/services';
import { Button } from '../components/Button';
import { DictationButton, withWords } from '../components/DictationButton';
import { StatusLine } from '../components/StatusLine';
import { UntrustedText } from '../components/UntrustedText';
import { SETUP_PATH } from '../screens/Settings';
import { RulesOffer, wantsRules } from '../screens/YourRules';
import { Working } from '../talk/Listening';
import { Created } from './Created';
import { ModelKeyStep } from './ModelKeyStep';
import { Plan } from './Plan';
import { addedId, type Born, drawn, type PlanChange, requestFor, standIn, type Waiting } from './plan-edits';
import { type ChatView, viewOf } from './view';

export const JUST_DO_IT = 'Just set it up';
/**
 * How often the page looks at the chat again: whether what waits was approved, here or at a terminal, and what a call
 * talking to the same setup chat changed in the draft (PANT-3398).
 */
export const LOOK_AGAIN_MS = 4000;

const failure = (error: unknown): string =>
  error instanceof OperationError ? error.message : 'Cardea could not be reached. Try again.';

/**
 * The owner's own words in the setup talk (PANT-3617): what they typed, drawn as plain text in their own bubble, not
 * boxed and labelled as outside text. Still a React text node, never markup.
 */
export function OwnWords({ text, truncated = false }: { text: string; truncated?: boolean }) {
  return (
    <p className="setup-own">
      <span className="visually-hidden">You: </span>
      {text}
      {truncated ? <span className="muted small"> (shortened)</span> : null}
    </p>
  );
}

/** What happens with one answer besides drawing it. */
interface Hooks {
  /** Runs at once with the answer, before it is drawn (or passed over as older than one already drawn). */
  answered?(view: ChatView): void;
  failed?(error: unknown): void;
}

export function SetupChat() {
  const { client } = useServices();
  const { slug } = useSelection();
  // The latest answer drawn; `chat` below is that answer with the plan changes not yet saved laid over it.
  const [server, setServer] = useState<ChatView | null>(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unsaved, setUnsaved] = useState<string | null>(null);
  const open = useRef(0);
  const crossed = useRef(false);
  const end = useRef<HTMLDivElement>(null);
  // Every call is numbered when it starts; an answer is drawn only if no later call's answer was drawn already, so
  // two calls at once cannot put an older draft back.
  const started = useRef(0);
  const shown = useRef(0);
  const serverNow = useRef<ChatView | null>(null);
  // Plan changes on screen but not yet saved, sent one at a time from the front (PANT-3515).
  const waiting = useRef<Waiting[]>([]);
  const born = useRef<Born>(new Map());
  const pumping = useRef(false);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const id = server?.id;

  /** Runs one call and draws its answer; false when it failed. */
  const run = useCallback(
    async (work: () => Promise<CallResult<ChatAnswer>>, hooks: Hooks = {}): Promise<boolean> => {
      if (open.current > 0) crossed.current = true;
      open.current += 1;
      started.current += 1;
      const number = started.current;
      try {
        const result = await work();
        if (result.kind === 'done') {
          const view = viewOf(result.data, result.untrusted);
          hooks.answered?.(view);
          if (number > shown.current) {
            shown.current = number;
            serverNow.current = view;
            setServer(view);
          } else crossed.current = true;
        }
        setError(null);
        return true;
      } catch (caught) {
        if (hooks.failed) hooks.failed(caught);
        else setError(failure(caught));
        return false;
      } finally {
        open.current -= 1;
        // Two calls at once, a line and an edit: look once more so the page ends on the newest draft.
        if (open.current === 0 && crossed.current) {
          crossed.current = false;
          started.current += 1;
          const last = started.current;
          await client.call('setup.chat.show', id === undefined ? {} : { chat_id: id }).then(
            (result) => {
              if (result.kind !== 'done' || last <= shown.current) return;
              shown.current = last;
              serverNow.current = viewOf(result.data, result.untrusted);
              setServer(serverNow.current);
            },
            () => {},
          );
        }
      }
    },
    [client, id],
  );

  /** Sends the waiting plan changes, one at a time and in order, until none is left. */
  const pump = useCallback(
    async (chatId: string) => {
      if (pumping.current) return;
      pumping.current = true;
      try {
        while (waiting.current.length > 0) {
          const next = waiting.current[0] as Waiting;
          const now = serverNow.current;
          const request = now === null ? null : requestFor(next, now, born.current);
          if (request === null) {
            if (next.adds !== undefined) born.current.set(next.adds, null);
            waiting.current.shift();
            redraw();
            continue;
          }
          await run(() => client.call('setup.chat.edit', { chat_id: chatId, ...request }), {
            // The change leaves the queue in the same moment its answer is drawn, so it never shows twice.
            answered(view) {
              if (next.adds !== undefined) born.current.set(next.adds, addedId(next.change, view));
              waiting.current.shift();
            },
            failed(caught) {
              if (next.adds !== undefined) born.current.set(next.adds, null);
              waiting.current.shift();
              setUnsaved(`Not saved: ${failure(caught)}`);
              redraw();
            },
          });
          // An answer that was not a draft (it never is for an edit) still lets the next change go.
          if (waiting.current[0] === next) {
            waiting.current.shift();
            redraw();
          }
        }
      } finally {
        pumping.current = false;
      }
    },
    [client, run],
  );

  const chat = server === null ? null : drawn(server, waiting.current, born.current);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the chat is opened once
  useEffect(() => {
    void run(() => client.call('setup.chat.start', {}));
  }, [client]);

  const count = (chat?.lines.length ?? 0) + (sending === null ? 0 : 1);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new line scrolls the conversation to its end
  useEffect(() => {
    const list = end.current?.parentElement;
    if (list) list.scrollTop = list.scrollHeight;
  }, [count]);

  const looking = chat?.made.some((one) => one.state === 'waiting') === true;
  useEffect(() => {
    if (id === undefined) return;
    const timer = setInterval(() => {
      if (open.current === 0 && waiting.current.length === 0) {
        void run(() => client.call('setup.chat.show', { chat_id: id }));
      }
    }, LOOK_AGAIN_MS);
    return () => clearInterval(timer);
  }, [client, id, run]);

  // Once nothing waits any more, Create goes on by itself: it adds what depended on the approval and lets this page
  // talk to the new receptionist. What was refused or ran out is asked for again only by choosing it.
  const waited = useRef(false);
  const refused = chat?.made.some((one) => one.state === 'not_made') === true;
  useEffect(() => {
    if (looking) waited.current = true;
    else if (waited.current && id !== undefined) {
      waited.current = false;
      if (!refused) void run(() => client.call('setup.chat.finish', { chat_id: id }));
    }
  }, [client, id, looking, refused, run]);

  if (chat === null) {
    return error ? <StatusLine tone="bad">{error}</StatusLine> : <p className="muted">Opening the chat...</p>;
  }

  const say = async (words: string) => {
    setSending(words);
    const sent = await run(() => client.call('setup.chat.say', { chat_id: chat.id, text: words }));
    setSending(null);
    return sent;
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const words = text.trim();
    if (words === '' || sending !== null) return;
    setText('');
    if (!(await say(words))) setText(words);
  };
  /** A plan change shows at once and is sent after those before it. */
  const change = (one: PlanChange) => {
    const adds =
      one.kind === 'edit' && one.edit.what !== 'company' && one.edit.id === undefined ? standIn() : undefined;
    waiting.current.push(adds === undefined ? { change: one } : { change: one, adds });
    setUnsaved(null);
    redraw();
    void pump(chat.id);
  };
  const alone = async (work: () => Promise<CallResult<ChatAnswer>>) => {
    setBusy(true);
    await run(work);
    setBusy(false);
  };
  const check = () => void alone(() => client.call('setup.chat.show', { chat_id: chat.id }));
  const finish = () => void alone(() => client.call('setup.chat.finish', { chat_id: chat.id }));
  const again = () => {
    // A new chat: what waited belonged to the old one.
    waiting.current = [];
    void alone(() => client.call('setup.chat.start', { fresh: true }));
  };

  const begun = chat.made.some((one) => one.state !== 'not_made');
  // "Tell me how you want calls to come through" leads to Your rules (PANT-3530), matched on the operator's own words.
  const asksRules = chat.lines.some((line) => line.who === 'you' && wantsRules(line.text));
  return (
    <section aria-labelledby="setup-chat-title">
      <h1 id="setup-chat-title">Tell me what you want</h1>
      {error ? <StatusLine tone="bad">{error}</StatusLine> : null}
      {unsaved ? <StatusLine tone="bad">{unsaved}</StatusLine> : null}
      <div className="setup-chat">
        <div className="setup-talk">
          {begun ? <Created chat={chat} busy={busy} onFinish={finish} onDecided={check} /> : null}
          {chat.model.ready || begun ? null : <ModelKeyStep planBelow model={chat.model} busy={busy} onCheck={check} />}
          <section className="card" aria-label="Setup chat">
            <div className="setup-lines" role="log" aria-label="Conversation">
              {chat.lines.map((line, index) => (
                // The lines only ever grow, so their place is their identity.
                // biome-ignore lint/suspicious/noArrayIndexKey: an append-only transcript
                <div key={index} data-who={line.who}>
                  {line.who === 'you' ? (
                    <OwnWords text={line.text} truncated={line.truncated} />
                  ) : (
                    <UntrustedText
                      text={line.text}
                      source="assistant"
                      label="Setup assistant"
                      truncated={line.truncated}
                    />
                  )}
                </div>
              ))}
              {sending === null ? null : (
                <div data-who="you">
                  <OwnWords text={sending} />
                </div>
              )}
              <div ref={end} className="small muted" role="status">
                {sending !== null ? (
                  <Working>Thinking...</Working>
                ) : chat.waiting ? (
                  'Take your time. Write when you are back.'
                ) : null}
              </div>
            </div>
            {asksRules ? <RulesOffer /> : null}
            {begun ? null : (
              <form className="setup-say" onSubmit={submit}>
                <label htmlFor="setup-text" className="small">
                  What you want, in your own words. Never type a password or a key here.
                </label>
                <textarea
                  id="setup-text"
                  className="field"
                  rows={2}
                  maxLength={2000}
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }}
                />
                <div className="actions">
                  <Button type="submit" disabled={sending !== null || !text.trim()}>
                    Send
                  </Button>
                  <DictationButton
                    slug={slug}
                    onWords={(heard) => setText((now) => withWords(now, heard).slice(0, 2000))}
                  />
                  {chat.ready ? null : (
                    <Button variant="secondary" disabled={sending !== null} onClick={() => void say(JUST_DO_IT)}>
                      {JUST_DO_IT}
                    </Button>
                  )}
                </div>
              </form>
            )}
          </section>
          {begun ? null : (
            <section className="card" aria-label="Create">
              <Button disabled={busy || sending !== null || !chat.ready || !chat.model.ready} onClick={finish}>
                {busy ? 'Working...' : 'Create'}
              </Button>
              <p className="small muted" role="status">
                {chat.missing.length > 0
                  ? `Still needed: ${chat.missing.join('; ')}.`
                  : chat.model.ready
                    ? 'Look at the plan, then choose Create. It answers nobody until you switch that on.'
                    : 'The plan is complete. It needs a model before Create.'}
              </p>
            </section>
          )}
          <p className="small">
            <Link href={SETUP_PATH}>Go step by step instead</Link>
          </p>
          <Button variant="secondary" disabled={busy || sending !== null} onClick={again}>
            {chat.state === 'done' ? 'Set up something else' : 'Start over'}
          </Button>
        </div>
        <Plan chat={chat} change={change} />
      </div>
    </section>
  );
}
