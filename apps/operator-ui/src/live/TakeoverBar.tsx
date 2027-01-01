// The controls of a live call (ui-takeover-controls): say a line, take the conversation and give it
// back, put the call through, end it. Every press is an operation, and what the bar then shows follows
// the event stream alone: nothing here guesses that a control worked.
//
// - Who answers comes from `takeover.state`, and so does who holds the conversation: this browser's
//   own session id means "you", any other is "another device".
// - Take over, Put through and End ask first, with the exact text the operation returned.
// - No control has a field for a number. "Put through" names a configured target by its label and
//   sends its id; the only free text is the line to speak.
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { type CallOptions, OperationError } from '../api/client';
import type { LiveCallRef, LiveCallSummary } from '../api/operations';
import { type BrowserSession, idInCompany } from '../api/session';
import { useTalking } from '../app/holding';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { PauseIcon } from '../components/icons';
import { StatusLine } from '../components/StatusLine';
import { ConfirmSheet, type ConfirmSheetProps } from './ConfirmSheet';
import { type Clock, useNow } from './LiveHeader';
import type { Forward, SessionView } from './reduce';
import { SayBox } from './SayBox';
import { clock, forwardLabel, lengthLeftText, refusalText } from './text';

/** What the bar says once nothing steers the call any more: its end, or how the put-through went. */
function leavingText(leaving: 'end' | 'forward', state: Forward['state'] | undefined): [string, string] {
  if (leaving === 'end') return ['Ending the call', 'The caller hears the closing line.'];
  switch (state) {
    case 'reached':
      return ['Put through', 'Somebody took the call. It is no longer with Cardea.'];
    case 'not_reached':
    case 'failed':
      return ['Nobody took the call', 'A caller who stays on the line can leave a message with Cardea.'];
    default:
      return ['Putting the call through', 'The result shows here as soon as it is known.'];
  }
}

const NOT_AVAILABLE = 'not available on this channel';

type Asked = 'take' | 'forward' | 'end';
type Sheet = Pick<ConfirmSheetProps, 'title' | 'detail' | 'action' | 'variant'>;

/** What each confirmation says besides the operation's own text. */
function sheetFor(asked: Asked, target: string): Sheet {
  switch (asked) {
    case 'take':
      return {
        title: 'Take over this call?',
        detail: 'Cardea stops answering. The caller hears only the lines you type until you release.',
        action: 'Take over',
      };
    case 'forward':
      return {
        title: `Put this call through to ${target}?`,
        detail: 'The call leaves Cardea now, even when questions are still open.',
        action: 'Put through',
      };
    case 'end':
      return {
        title: 'End this call?',
        detail: 'The caller hears the closing line and the call is closed. This cannot be undone.',
        action: 'End call',
        variant: 'danger',
      };
  }
}

/** The live row of this call, read again when the panel opens on it and when who answers changes. */
function useLiveRow({ slug, session_id }: LiveCallRef, mode: string): LiveCallSummary | null | undefined {
  const { client } = useServices();
  const [row, setRow] = useState<LiveCallSummary | null | undefined>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `mode` asks again, since settings can change meanwhile
  useEffect(() => {
    let live = true;
    client.call('calls.live.list', { slug }).then(
      (result) => {
        if (!live || result.kind !== 'done') return;
        setRow(result.data.sessions.find((session) => session.session_id === session_id) ?? null);
      },
      () => {
        // Without it "Put through" still works; it names no target.
      },
    );
    return () => {
      live = false;
    };
  }, [client, slug, session_id, mode]);
  return row;
}

export interface TakeoverBarProps {
  slug: string;
  view: SessionView;
  /** The clock of the countdown to the call-length limit; tests and replays inject their own. */
  now?: Clock;
}

export function TakeoverBar({ slug, view, now = Date.now }: TakeoverBarProps) {
  const { client, session } = useServices();
  const id = useId();
  const ref: LiveCallRef = { slug, session_id: view.session.id };
  const row = useLiveRow(ref, view.takeover);
  const [busy, setBusy] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const pressed = useRef(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [sheet, setSheet] = useState<(Sheet & { text: string }) | null>(null);
  const answer = useRef<((accepted: boolean) => void) | null>(null);
  const bar = useRef<HTMLElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  const taken = view.takeover === 'operator';
  const signedIn = (session as Partial<BrowserSession>).id?.() || null;
  const own = signedIn && idInCompany(signedIn);
  // A session with no id of its own (the development proxy) cannot tell; it shows its own words.
  const mine = taken && (own === null || view.holder === own);
  useTalking(mine);
  const leaving = view.leaving ?? (view.forward?.state === 'attempting' ? 'forward' : null);
  // The warning before the call-length limit (PANT-3304), counted down while somebody holds the call.
  const endsAt = taken && leaving === null ? view.lengthEndsAt : null;
  const time = useNow(now, endsAt !== null);

  // --- what this call can do ---------------------------------------------------

  // A panel that joined after `session.started` was dropped has the controls from the live list.
  const controls = view.session.startedAt === null && row ? row.controls : view.session.controls;
  const can = (control: string) => controls.includes(control);
  // Two or three phones are set up: the person picks one; the first is the one tried by itself (PANT-3738).
  const phones = row?.forward_targets ?? [];
  const to = phones.find(({ id }) => id === chosen) ?? row?.forward_target ?? null;
  const label = forwardLabel(to?.label);
  const noForward = can('forward_now')
    ? row && row.forward_target === null
      ? 'no forward target is set up'
      : null
    : view.session.mode === 'message_only'
      ? 'nobody took this call before, so it is not put through again'
      : NOT_AVAILABLE;
  const reasons = [
    !taken && !can('take') ? `Take over: ${NOT_AVAILABLE}.` : null,
    noForward ? `Put through: ${noForward}.` : null,
    can('end') ? null : `End: ${NOT_AVAILABLE}.`,
  ].filter((reason) => reason !== null);

  // --- confirmations -----------------------------------------------------------

  const reply = useCallback((accepted: boolean) => {
    answer.current?.(accepted);
    answer.current = null;
    setSheet(null);
  }, []);
  // A call that ends under an open question answers it with no.
  useEffect(() => () => answer.current?.(false), []);
  useEffect(() => {
    if (leaving !== null) reply(false);
  }, [leaving, reply]);

  // --- the controls ------------------------------------------------------------

  const run = async (send: (options: CallOptions) => Promise<unknown>, asked?: Asked): Promise<boolean> => {
    setProblem(null);
    const confirm = (text: string) =>
      new Promise<boolean>((resolve) => {
        if (asked === undefined) return resolve(false);
        answer.current = resolve;
        setSheet({ ...sheetFor(asked, label), text });
      });
    try {
      await send({ confirm });
      return true;
    } catch (error) {
      const failed = error instanceof OperationError ? error : new OperationError('', '', 0);
      if (failed.code !== 'confirm_declined') setProblem(refusalText(failed.code, failed.message));
      return false;
    }
  };
  // One press at a time. The buttons stay focusable meanwhile, so the focus is not lost with them.
  const press = async (send: (options: CallOptions) => Promise<unknown>, asked?: Asked) => {
    if (pressed.current) return;
    pressed.current = true;
    setBusy(true);
    await run(send, asked);
    pressed.current = false;
    setBusy(false);
  };

  const target = to ? { target_id: to.id } : {};
  const take = () => press((options) => client.call('calls.live.take', ref, options), 'take');
  const release = () => press((options) => client.call('calls.live.release', ref, options));
  const forward = () =>
    press((options) => client.call('calls.live.forward', { ...ref, ...target }, options), 'forward');
  const end = () => press((options) => client.call('calls.live.end', ref, options), 'end');
  const say = (line: string) => run((options) => client.call('calls.live.say', { ...ref, line }, options));

  // --- following who answers -----------------------------------------------------

  // What was refused while somebody else held the conversation is no longer true once that changes.
  const who = `${view.takeover} ${view.holder ?? ''}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: it is the change that clears the message
  useEffect(() => setProblem(null), [who]);

  const before = useRef(mine);
  useEffect(() => {
    if (before.current === mine) return;
    before.current = mine;
    // Yours now: type the first line at once. Handed back: the pressed control is gone, so the focus
    // goes to the one in its place rather than to the top of the page.
    const at = document.activeElement;
    if (mine) box.current?.focus();
    else if (at !== box.current && (at === document.body || bar.current?.contains(at))) {
      bar.current?.querySelector<HTMLButtonElement>('[data-control="take"]')?.focus();
    }
  }, [mine]);

  if (leaving !== null) {
    const [title, detail] = leavingText(leaving, view.forward?.state);
    return (
      <section ref={bar} className="takeover" data-slot="controls" data-mode="leaving" aria-label="Call controls">
        <p className="takeover-who" role="status">
          <strong>{title}</strong>
          <span className="small">{detail}</span>
        </p>
      </section>
    );
  }

  const mode = mine ? 'operator' : taken ? 'other' : 'model';
  return (
    <section ref={bar} className="takeover" data-slot="controls" data-mode={mode} aria-label="Call controls">
      <p className="takeover-who" role="status">
        <strong>
          {mine ? 'You have the conversation' : taken ? 'Another device has the conversation' : 'Cardea is answering'}
        </strong>
        {taken ? (
          <span className="small">
            {mine
              ? 'Cardea stays quiet until you release it, or for two minutes without a line.'
              : 'You can still type a line, hand it back to Cardea, put it through or end it.'}
          </span>
        ) : null}
      </p>
      {endsAt !== null ? (
        <p className="status warn" data-slot="length-left">
          <PauseIcon />
          {/* Announced when it appears and when the limit is reached; the countdown itself is not. */}
          <span role="status">{lengthLeftText(endsAt - time)}</span>
          {endsAt - time > 0 ? <span role="timer">{clock(endsAt - time)} left</span> : null}
        </p>
      ) : null}
      {problem ? <StatusLine tone="warn">{problem}</StatusLine> : null}
      <div className="takeover-actions">
        {mine ? null : (
          <Button
            data-control="take"
            variant={taken ? 'secondary' : 'primary'}
            disabled={!can('take')}
            aria-disabled={busy}
            aria-describedby={reasons.length > 0 ? `${id}-why` : undefined}
            onClick={take}
          >
            Take over
          </Button>
        )}
        {taken ? (
          <Button data-control="release" aria-disabled={busy} onClick={release}>
            Release
          </Button>
        ) : null}
        {phones.length > 1 && noForward === null ? (
          <label className="takeover-to">
            <span className="visually-hidden">Put through to</span>
            <select className="field" value={to?.id ?? ''} onChange={(event) => setChosen(event.target.value)}>
              {phones.map((phone) => (
                <option key={phone.id} value={phone.id}>
                  {forwardLabel(phone.label)}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <Button
          data-control="forward"
          variant="secondary"
          disabled={noForward !== null}
          aria-disabled={busy}
          aria-describedby={reasons.length > 0 ? `${id}-why` : undefined}
          onClick={forward}
        >
          Put through
        </Button>
        <Button
          data-control="end"
          variant="danger"
          disabled={!can('end')}
          aria-disabled={busy}
          aria-describedby={reasons.length > 0 ? `${id}-why` : undefined}
          onClick={end}
        >
          End
        </Button>
      </div>
      {reasons.length > 0 ? (
        <p id={`${id}-why`} className="takeover-why">
          {reasons.join(' ')}
        </p>
      ) : null}
      <SayBox ref={box} onSay={say} unavailable={can('say') ? null : `Typing a line: ${NOT_AVAILABLE}.`} />
      {sheet ? <ConfirmSheet {...sheet} onAnswer={reply} /> : null}
    </section>
  );
}
