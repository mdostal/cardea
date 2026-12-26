// "Tell me what you want" (PANT-3394): the setup chat with the plan it fills in beside it. The page holds nothing of
// its own: each answer of the setup.chat operations is the whole chat and the whole draft, so a reload goes on
// where it was. Create is `setup.chat.finish`; what it made comes back part by part (Created.tsx).
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { type CallResult, OperationError } from '../api/client';
import type { SetupChat as ChatAnswer, SetupChatEdit } from '../api/operations';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { UntrustedText } from '../components/UntrustedText';
import { SETUP_PATH } from '../screens/Settings';
import { RulesOffer, wantsRules } from '../screens/YourRules';
import { Created } from './Created';
import { ModelKeyStep } from './ModelKeyStep';
import { Plan } from './Plan';
import { type ChatView, viewOf } from './view';

export const JUST_DO_IT = 'Just set it up';
/**
 * How often the page looks at the chat again: whether what waits was approved, here or at a terminal, and what a call
 * talking to the same setup chat changed in the draft (PANT-3398).
 */
export const LOOK_AGAIN_MS = 4000;

const failure = (error: unknown): string =>
  error instanceof OperationError ? error.message : 'Cardea could not be reached. Try again.';

export function SetupChat() {
  const { client } = useServices();
  const [chat, setChat] = useState<ChatView | null>(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = useRef(0);
  const crossed = useRef(false);
  const end = useRef<HTMLDivElement>(null);
  const id = chat?.id;

  /** Runs one call and draws its answer; false when it failed. */
  const run = useCallback(
    async (work: () => Promise<CallResult<ChatAnswer>>): Promise<boolean> => {
      if (open.current > 0) crossed.current = true;
      open.current += 1;
      try {
        const result = await work();
        if (result.kind === 'done') setChat(viewOf(result.data, result.untrusted));
        setError(null);
        return true;
      } catch (caught) {
        setError(failure(caught));
        return false;
      } finally {
        open.current -= 1;
        // Two calls at once, a line and an edit: the answer that came last may be the older one.
        if (open.current === 0 && crossed.current) {
          crossed.current = false;
          await client.call('setup.chat.show', id === undefined ? {} : { chat_id: id }).then(
            (result) => result.kind === 'done' && setChat(viewOf(result.data, result.untrusted)),
            () => {},
          );
        }
      }
    },
    [client, id],
  );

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
      if (open.current === 0) void run(() => client.call('setup.chat.show', { chat_id: id }));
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
  const save = (edit: SetupChatEdit) => void run(() => client.call('setup.chat.edit', { chat_id: chat.id, ...edit }));
  const alone = async (work: () => Promise<CallResult<ChatAnswer>>) => {
    setBusy(true);
    await run(work);
    setBusy(false);
  };
  const check = () => void alone(() => client.call('setup.chat.show', { chat_id: chat.id }));
  const finish = () => void alone(() => client.call('setup.chat.finish', { chat_id: chat.id }));
  const again = () => void alone(() => client.call('setup.chat.start', { fresh: true }));

  const started = chat.made.some((one) => one.state !== 'not_made');
  // "Tell me how you want calls to come through" leads to Your rules (PANT-3530), matched on the operator's own words.
  const asksRules = chat.lines.some((line) => line.who === 'you' && wantsRules(line.text));
  return (
    <section aria-labelledby="setup-chat-title">
      <h1 id="setup-chat-title">Tell me what you want</h1>
      {error ? <StatusLine tone="bad">{error}</StatusLine> : null}
      <div className="setup-chat">
        <div className="setup-talk">
          {started ? <Created chat={chat} busy={busy} onFinish={finish} onDecided={check} /> : null}
          {chat.model.ready || started ? null : <ModelKeyStep model={chat.model} busy={busy} onCheck={check} />}
          <section className="card" aria-label="Setup chat">
            <div className="setup-lines" role="log" aria-label="Conversation">
              {chat.lines.map((line, index) => (
                // The lines only ever grow, so their place is their identity.
                // biome-ignore lint/suspicious/noArrayIndexKey: an append-only transcript
                <div key={index} data-who={line.who}>
                  <UntrustedText
                    text={line.text}
                    source={line.who === 'you' ? 'operator' : 'assistant'}
                    label={line.who === 'you' ? 'You' : 'Setup assistant'}
                    truncated={line.truncated}
                  />
                </div>
              ))}
              {sending === null ? null : (
                <div data-who="you">
                  <UntrustedText text={sending} source="operator" label="You" />
                </div>
              )}
              <div ref={end} className="small muted">
                {sending !== null ? 'Thinking...' : chat.waiting ? 'Take your time. Write when you are back.' : null}
              </div>
            </div>
            {asksRules ? <RulesOffer /> : null}
            {started ? null : (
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
                  {chat.ready ? null : (
                    <Button variant="secondary" disabled={sending !== null} onClick={() => void say(JUST_DO_IT)}>
                      {JUST_DO_IT}
                    </Button>
                  )}
                </div>
              </form>
            )}
          </section>
          {started ? null : (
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
        <Plan chat={chat} save={save} />
      </div>
    </section>
  );
}
