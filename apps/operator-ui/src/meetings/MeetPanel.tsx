// Setting up Cardea in Google Meet's side panel (PANT-4315, D197), under "Ways into your meetings". What is missing comes
// first: without an https address there is nothing else to do. The steps, the text for Google's console and the browsers
// with a pass come from `meetings.panel.show`. The panel shows a code; typing it here is the approval.
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import type { OperationOutput } from '../api/operations';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { PrivateAddress } from '../screens/PrivateAddress';
import { useStep } from '../screens/step';

type Shown = OperationOutput<'meetings.panel.show'>;
const day = (at: string) => new Date(at).toLocaleDateString(undefined, { dateStyle: 'medium' });

export function MeetPanel({ slug }: { slug: string }) {
  const { client, person } = useServices();
  const [shown, setShown] = useState<Shown | null>(null);
  const [number, setNumber] = useState('');
  const [code, setCode] = useState('');
  const [said, setSaid] = useState('');
  const { busy, problem, run } = useStep();
  const load = useCallback(async () => {
    const answer = await client.call('meetings.panel.show', { slug });
    if (answer.kind !== 'done') return;
    setShown(answer.data);
    setNumber(answer.data.project_number ?? '');
  }, [client, slug]);
  useEffect(() => {
    load().catch(() => setSaid('The set-up of the Google Meet panel could not be read.'));
  }, [load]);

  /** One step, then the page is read again and says what was done. */
  const step = (act: () => Promise<unknown>, done: string) =>
    run(async () => {
      setSaid('');
      await act();
      await load();
      setSaid(done);
    });
  const keepNumber = (event: FormEvent) => {
    event.preventDefault();
    void step(() => client.call('meetings.panel.set', { project_number: number.trim() }), 'The number is kept.');
  };
  const approve = (event: FormEvent) => {
    event.preventDefault();
    void step(async () => {
      await person.approvePanel(slug, code.trim());
      setCode('');
    }, 'The panel is open in that browser now.');
  };
  const copy = () =>
    void step(() => navigator.clipboard.writeText(shown?.manifest ?? ''), 'The text is on your clipboard.');

  return (
    <section className="card" aria-labelledby="meet-panel">
      <h2 id="meet-panel">Cardea inside Google Meet</h2>
      <p>The notes, a stop button and a place to ask, in the side panel of the meeting you are in.</p>
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      {said ? <StatusLine tone="info">{said}</StatusLine> : null}
      {shown?.needs.map((need) => (
        <p key={need}>{need}</p>
      ))}
      {shown === null ? null : shown.address === null ? (
        <PrivateAddress onSet={() => void load()} />
      ) : (
        <>
          <ol>
            {shown.steps.map(({ title, detail, opens }) => (
              <li key={title}>
                <strong>{title}.</strong> {detail}{' '}
                {opens ? (
                  <a href={opens} target="_blank" rel="noreferrer">
                    Open the page
                  </a>
                ) : null}
              </li>
            ))}
          </ol>
          <form onSubmit={keepNumber}>
            <label>
              The number of your Google project{' '}
              <input
                className="field"
                inputMode="numeric"
                value={number}
                onChange={({ target }) => setNumber(target.value)}
              />
            </label>{' '}
            <Button type="submit" variant="secondary" disabled={busy || number.trim() === ''}>
              Keep the number
            </Button>
          </form>
          <details>
            <summary>The text for the deployment</summary>
            <pre className="command">
              <code>{shown.manifest}</code>
            </pre>
            <Button variant="secondary" disabled={busy} onClick={copy}>
              Copy the text
            </Button>
          </details>
          <form onSubmit={approve}>
            <label>
              The code the panel shows{' '}
              <input
                className="field"
                autoComplete="off"
                value={code}
                onChange={({ target }) => setCode(target.value)}
              />
            </label>{' '}
            <Button type="submit" disabled={busy || code.trim() === ''}>
              Open the panel
            </Button>
          </form>
          <p className="small muted">
            Type only a code you see in your own Google Meet. That browser can then send {slug} into any Google Meet
            whose code it knows, read and stop the notes there, and ask about them. It cannot change settings, approve
            anything or see your calls. After 30 days it asks again; signing out here closes what you opened since you
            last signed in. Withdraw the others below.
          </p>
          {shown.passes.length > 0 ? (
            <ul aria-label="Browsers with the panel">
              {shown.passes.map(({ id, device, created_at, expires_at }) => (
                <li key={id}>
                  {device}, since {day(created_at)}, until {day(expires_at)}{' '}
                  <Button
                    variant="secondary"
                    disabled={busy}
                    aria-label={`Withdraw ${device}, since ${day(created_at)}`}
                    onClick={() =>
                      void step(
                        () => client.call('meetings.panel.withdraw', { slug, pass: id }),
                        'Withdrawn. That panel shows a code again.',
                      )
                    }
                  >
                    Withdraw
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
          <p className="small muted">{shown.from_google}</p>
        </>
      )}
    </section>
  );
}
