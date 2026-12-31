// Google Calendar by one sign-in for the whole install (s29-google-one-sign-in, PANT-3661). The Google client is
// asked once, with numbered steps and the exact return address to copy; after that, choosing Google goes straight to
// Google's own page, and one consent reads and books for every receptionist chosen. The client secret goes from its
// box into one request and is never read into the page's state. The account name came from Google: it is text.
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { OperationError } from '../api/client';
import type { GoogleState, KeyField } from '../api/person';
import { atDoor } from '../api/place';
import { useReceptionists } from '../app/receptionists';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { Failed, Loading } from '../components/Loading';
import { StatusLine } from '../components/StatusLine';
import { KEY_KEPT, KeyBoxes, takeKeys } from '../setup/AdapterKeyForm';
import { MeetTranscripts } from './MeetTranscripts';
import { useStep, words } from './step';

export const CONNECT_GOOGLE = 'Connect Google';
export const REMOVE_GOOGLE = 'Remove Google';

const SECRET: KeyField = {
  name: 'CLIENT_SECRET',
  label: 'Client secret',
  required: true,
  about: 'Shown next to the client id in Google Cloud.',
};

const leaveForGoogle = (url: string) => window.location.assign(url);

/** The address to copy, with a button that copies it. */
function Copy({ text }: { text: string }) {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied('Copied.');
    } catch {
      setCopied('Select it and copy it by hand.');
    }
  };
  return (
    <span className="copy-line">
      <code>{text}</code>{' '}
      <Button variant="secondary" onClick={() => void copy()}>
        Copy
      </Button>{' '}
      {copied ? <span className="small muted">{copied}</span> : null}
    </span>
  );
}

/** Giving the install's client: the numbered steps, then the id and the secret. */
function GiveClient({ state, onGiven }: { state: GoogleState; onGiven(state: GoogleState): void }) {
  const { person } = useServices();
  const { busy, problem, run } = useStep();
  const [clientId, setClientId] = useState('');
  const send = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const secret = takeKeys(event.currentTarget, [SECRET])[SECRET.name] ?? '';
    void run(async () => onGiven(await person.giveGoogleClient(clientId.trim(), secret)));
  };
  return (
    <form className="model-key" onSubmit={send} autoComplete="off">
      <p>Google needs a client of your own, made once for all your receptionists. It takes about five minutes.</p>
      <ol className="connect-steps">
        {state.steps.map((step) => (
          <li key={step.text}>
            {step.url ? (
              <a href={step.url} target="_blank" rel="noopener noreferrer">
                {step.text}
              </a>
            ) : (
              step.text
            )}
            {step.copy ? (
              <>
                <br />
                <Copy text={step.copy} />
              </>
            ) : null}
          </li>
        ))}
      </ol>
      <label>
        <span className="small">Client id</span>
        <input
          className="field"
          value={clientId}
          disabled={busy}
          placeholder="....apps.googleusercontent.com"
          onChange={(event) => setClientId(event.target.value)}
        />
      </label>
      <KeyBoxes title="" keys={[SECRET]} disabled={busy} />
      <p className="small muted">{KEY_KEPT}</p>
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      <Button type="submit" disabled={busy || clientId.trim() === ''}>
        {busy ? 'Saving...' : 'Save the client'}
      </Button>
    </form>
  );
}

export function GoogleConnect({
  slug,
  onDone,
  onQuick,
  goTo = leaveForGoogle,
}: {
  slug: string;
  /** Already granted: the receptionists it was set up for. */
  onDone(connected: string[]): void;
  /** The quick way instead: Cal.com. */
  onQuick(): void;
  goTo?: (url: string) => void;
}) {
  const { person } = useServices();
  const { nameOf } = useReceptionists();
  const { busy, problem, run } = useStep();
  const [state, setState] = useState<GoogleState | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [chosen, setChosen] = useState<readonly string[]>([slug]);
  const [registered, setRegistered] = useState(false);
  const [removed, setRemoved] = useState<string[] | null>(null);
  const load = useCallback(() => {
    setFailed(null);
    person.google().then(setState, (error) => setFailed(words(error)));
  }, [person]);
  useEffect(load, [load]);

  if (state === null) return failed ? <Failed retry={load}>{failed}</Failed> : <Loading what="Google" />;

  // Google cannot come back to an address of several companies; the service says where it is connected instead.
  if (atDoor() && !state.granted)
    return (
      <section className="card" aria-labelledby="google-connect">
        <h2 id="google-connect">Google Calendar</h2>
        <StatusLine tone="info">{state.register}</StatusLine>
        <p className="small">
          {state.quick}{' '}
          <Button variant="secondary" onClick={onQuick}>
            Use Cal.com
          </Button>
        </p>
      </section>
    );

  const connect = () =>
    run(async () => {
      const answer = await person.connectGoogle(chosen, registered);
      if ('consent_url' in answer) goTo(answer.consent_url);
      else if (answer.connected.length > 0) onDone(answer.connected);
      else {
        const why = answer.failed.map((one) => `${nameOf(one.receptionist)}: ${one.problem}`).join(' ');
        throw new OperationError('invalid_input', why || 'No receptionist was set up on Google.', 400);
      }
    });
  const remove = () =>
    run(async () => {
      setRemoved((await person.removeGoogle()).removed);
      setState(await person.google());
    });

  return (
    <section className="card" aria-labelledby="google-connect">
      <h2 id="google-connect">Google Calendar</h2>
      {state.client ? null : (
        <>
          <p className="small">
            {state.quick}{' '}
            <Button variant="secondary" onClick={onQuick}>
              Use Cal.com
            </Button>
          </p>
          {state.may_change ? (
            <GiveClient state={state} onGiven={setState} />
          ) : (
            <StatusLine tone="bad" still>
              Google is not set up yet. Someone signed in for every receptionist gives the Google client once.
            </StatusLine>
          )}
        </>
      )}
      {state.client ? (
        <>
          {state.granted ? (
            <StatusLine tone="ok" still>
              {state.untrusted.account === null
                ? 'Google is connected.'
                : `Google is connected with the Google account ${state.untrusted.account}.`}
            </StatusLine>
          ) : (
            <p>Google asks you to sign in and allow Cardea to see and edit your calendars. Nothing to type here.</p>
          )}
          {removed !== null ? (
            <StatusLine tone="ok" still>
              {removed.length > 0
                ? `Google was given up and removed for ${removed.map(nameOf).join(', ')}.`
                : 'Google was given up.'}
            </StatusLine>
          ) : null}
          {state.problem ? <StatusLine tone="bad">{state.problem}</StatusLine> : null}
          <fieldset disabled={busy}>
            <legend>Read events and book for</legend>
            {state.receptionists.map((one) => (
              <label key={one.slug} className="opt">
                <input
                  type="checkbox"
                  checked={chosen.includes(one.slug)}
                  onChange={(change) =>
                    setChosen((now) =>
                      change.target.checked ? [...now, one.slug] : now.filter((other) => other !== one.slug),
                    )
                  }
                />
                <span className="opt-text">
                  <span>{nameOf(one.slug)}</span>
                  {one.reading && one.booking ? <small>Connected</small> : null}
                </span>
              </label>
            ))}
          </fieldset>
          {state.ready || atDoor() || (state.granted && !state.may_change) ? null : (
            <div className="google-consent">
              <p className="small">{state.register}</p>
              {state.redirect_uri ? <Copy text={state.redirect_uri} /> : null}
              <label className="small">
                <input
                  type="checkbox"
                  checked={registered}
                  disabled={busy}
                  onChange={(event) => setRegistered(event.currentTarget.checked)}
                />{' '}
                I added {state.redirect_uri ?? 'this address'} to my Google client
              </label>
            </div>
          )}
          {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
          <div className="actions start">
            <Button onClick={connect} disabled={busy || chosen.length === 0}>
              {busy ? 'Working...' : state.granted ? 'Use Google for these' : CONNECT_GOOGLE}
            </Button>
            {state.granted && state.may_change ? (
              <Button variant="secondary" onClick={remove} disabled={busy}>
                {REMOVE_GOOGLE}
              </Button>
            ) : null}
          </div>
          {state.granted && state.may_change ? (
            <p className="small muted">
              Removing gives the permission up at Google and takes Google away from every receptionist.
            </p>
          ) : null}
          {state.may_change && (state.transcripts.read || (state.granted && !atDoor())) ? (
            <MeetTranscripts
              state={state}
              chosen={chosen}
              registered={registered}
              goTo={goTo}
              onChanged={async () => setState(await person.google())}
            />
          ) : null}
        </>
      ) : null}
    </section>
  );
}
