// "Your own phone" (PANT-3665, D141): the signed-in person gives the one number Cardea may ring by itself, and
// answering a call to it confirms it. This card calls them now, says who calls, and shows how the last call went. What was said on a call is outside text and is rendered as text.
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import type { OperatorPhone, OperatorPhoneAsk } from '../api/person';
import { useNameOf } from '../app/receptionists';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { useStep } from './step';

export const OWN_PHONE_TITLE = 'Your own phone';
export const CALL_NOW = 'Call me now';
const LOOK_AGAIN_MS = 3_000;

const STATE: Record<string, string> = {
  ringing: 'Your phone is ringing now.',
  talking: 'You are talking now.',
  not_answered: 'You did not answer.',
  no_code: 'Somebody answered, but no code was keyed.',
  wrong_code: 'The code was wrong three times.',
  failed: 'The call did not work. It is not tried again by itself.',
  lost: 'Cardea stopped during the call. It is not placed again by itself.',
};
const RUNNING = ['ringing', 'talking'];

function LastCall({ last }: { last: NonNullable<OperatorPhone['last']> }) {
  return (
    <div data-last-call={last.state}>
      <StatusLine tone={last.state === 'done' ? 'ok' : RUNNING.includes(last.state) ? 'info' : 'warn'}>
        {STATE[last.state] ?? 'The last call went through.'}
      </StatusLine>
      {last.follow_ups.length > 0 ? (
        <>
          <h3>Kept for the agents</h3>
          <ul>
            {last.follow_ups.map((one, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the list only grows, and lines can repeat.
              <li key={i}>{one.text}</li>
            ))}
          </ul>
        </>
      ) : null}
      {last.lines.length > 0 ? (
        <details>
          <summary>What was said</summary>
          {last.lines.map((line, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the list only grows, and lines can repeat.
            <p key={i} className="small">
              <strong>{line.who === 'operator' ? 'You' : 'Cardea'}:</strong> {line.text}
            </p>
          ))}
        </details>
      ) : null}
    </div>
  );
}

export function YourOwnPhone() {
  const { person } = useServices();
  const nameOf = useNameOf();
  const [phone, setPhone] = useState<OperatorPhone | null>(null);
  const [changing, setChanging] = useState(false);
  const { busy, problem, run } = useStep();
  // A session that does not reach the whole install may not see this: then there is no card.
  const load = useCallback(() => person.operatorPhone().then(setPhone, () => undefined), [person]);
  useEffect(() => {
    void load();
  }, [load]);
  const running = phone?.last != null && RUNNING.includes(phone.last.state);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void load(), LOOK_AGAIN_MS);
    return () => clearInterval(timer);
  }, [running, load]);
  if (phone === null) return null;

  const ask = (what: OperatorPhoneAsk) => run(async () => setPhone(await person.operatorPhone(what)));
  const confirm = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const typed = new FormData(form);
    void run(async () => {
      setPhone(await person.operatorPhone({ number: String(typed.get('number')).replace(/[\s().-]/g, '') }));
      setChanging(false);
      form.reset();
    });
  };
  return (
    <section className="card" aria-labelledby="own-phone">
      <h2 id="own-phone">{OWN_PHONE_TITLE}</h2>
      <p>
        Your assistant can call you, tell you how the work goes and talk it over with you. It rings only the number you
        give here.
      </p>
      {phone.number ? <p>Confirmed: {phone.number}</p> : null}
      {phone.waiting ? (
        <p>Not confirmed yet: {phone.waiting}. It is yours once you answer a call and say something.</p>
      ) : null}
      {phone.last ? <LastCall last={phone.last} /> : null}
      {phone.problem && !running ? <StatusLine tone="warn">{phone.problem}</StatusLine> : null}
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      <div className="model-key">
        {phone.number || phone.waiting ? (
          <div>
            <Button disabled={busy || running || phone.problem !== null} onClick={() => ask({ call: 'now' })}>
              {CALL_NOW}
            </Button>{' '}
            <Button variant="quiet" onClick={() => setChanging(!changing)}>
              Change the number
            </Button>
          </div>
        ) : null}
        {(phone.number === null && phone.waiting === null) || changing ? (
          <form className="model-key" onSubmit={confirm} autoComplete="off">
            <label>
              <span className="small">Your number, with + and the country code</span>
              <input className="field" name="number" type="tel" required disabled={busy} />
            </label>
            <Button type="submit" disabled={busy || running}>
              {CALL_NOW}
            </Button>
          </form>
        ) : null}
        <label>
          <span className="small">Who calls you</span>
          <select
            className="field"
            value={phone.role ?? ''}
            disabled={busy || running}
            onChange={(event) => ask({ role: event.target.value || null })}
          >
            <option value="">Your team assistant, or who has the line</option>
            {phone.roles.map((slug) => (
              <option key={slug} value={slug}>
                {nameOf(slug)}
              </option>
            ))}
          </select>
        </label>
        <label className="opt">
          <input
            type="checkbox"
            checked={phone.agents}
            disabled={busy}
            onChange={(event) => ask({ agents: event.target.checked })}
          />
          <span className="opt-text">
            <span>Agents may ask for a call</span>
            <small>At most two a day, between 09:00 and 20:00.</small>
          </span>
        </label>
      </div>
    </section>
  );
}
