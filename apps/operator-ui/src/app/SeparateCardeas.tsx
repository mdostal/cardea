// "Kept apart" among the companies (s29-org-menu, PANT-3663, D140; s34): the other Cardeas of this computer, each a
// plain link to its own page, and nothing else of them, since nothing of them can be read here. After the list is drawn, the server is asked which of them answer (PANT-3702): one that
// does not is shown as "not running" instead of a link, and can be taken off the list after one question. Only the
// entry goes; that Cardea's home, files and service stay, and it adds itself again when it starts.
import { useEffect, useRef, useState } from 'react';
import { OperationError } from '../api/client';
import type { InstallEntry } from '../api/person';
import { Button } from '../components/Button';
import { OutIcon } from '../components/icons';
import { StatusLine } from '../components/StatusLine';
import { AddOrganisation } from './AddOrganisation';
import { useServices } from './services';

export const NOT_RUNNING = 'not running';

function Away({ one, onForgotten }: { one: InstallEntry; onForgotten(left: InstallEntry[]): void }) {
  const { person } = useServices();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const remove = useRef<HTMLButtonElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const back = useRef(false);

  useEffect(() => {
    if (asking) keep.current?.focus();
    else if (back.current) remove.current?.focus();
    back.current = asking;
  }, [asking]);

  const forget = async () => {
    setBusy(true);
    setProblem(null);
    try {
      onForgotten(await person.forgetInstall(one.address));
    } catch (error) {
      setProblem(error instanceof OperationError ? error.message : 'Not removed. Try again.');
      setBusy(false);
    }
  };

  return (
    <li className="who-row who-off" data-address={one.address}>
      <span>
        <span className="who-away">{one.name}</span> <span className="small muted">{NOT_RUNNING}</span>
      </span>
      {asking ? (
        <fieldset
          className="who-made who-ask"
          aria-label={`Remove ${one.name}?`}
          onKeyDown={(event) => {
            // Escape keeps the entry and leaves the question, not the chooser around it.
            if (event.key !== 'Escape' || busy) return;
            event.preventDefault();
            event.stopPropagation();
            setAsking(false);
          }}
        >
          <p className="small">
            Remove {one.name} from this list? Only the entry goes: its folder, files and service stay as they are, and
            it is listed again when it starts.
          </p>
          {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
          <div className="actions">
            <Button disabled={busy} onClick={() => void forget()}>
              Remove
            </Button>
            <Button ref={keep} variant="secondary" disabled={busy} onClick={() => setAsking(false)}>
              Keep
            </Button>
          </div>
        </fieldset>
      ) : (
        <Button
          ref={remove}
          variant="quiet"
          aria-label={`Remove ${one.name} from this list`}
          onClick={() => setAsking(true)}
        >
          Remove
        </Button>
      )}
    </li>
  );
}

export function SeparateCardeas({ others, canAdd }: { others: InstallEntry[]; canAdd: boolean }) {
  const { person } = useServices();
  const [listed, setListed] = useState(others);
  /** By address: whether it answered. Until the answer comes, each one is a link, so the menu never waits. */
  const [running, setRunning] = useState<Record<string, boolean>>({});
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    setListed(others);
    setRunning({});
    if (others.length === 0) return;
    let current = true;
    person.checkInstalls().then(
      (answer) => {
        if (current) setRunning(answer);
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [others, person]);

  return (
    <section aria-label="Kept apart">
      <h3 ref={heading} tabIndex={-1}>
        Kept apart
      </h3>
      {listed.length > 0 ? (
        <ul>
          {listed.map((one) =>
            running[one.address] === false ? (
              <Away
                key={one.address}
                one={one}
                onForgotten={(left) => {
                  setListed(left);
                  // The row is gone: focus stays in the group it was in.
                  heading.current?.focus();
                }}
              />
            ) : (
              <li key={one.address}>
                <a className="who-pick company-pick" href={one.address}>
                  <span className="tile-mark" aria-hidden="true">
                    {[...one.name.trim()][0]?.toUpperCase() ?? '·'}
                  </span>
                  <span className="who-words who-away">
                    {one.name}
                    <small>Opens its own page</small>
                  </span>
                  <OutIcon />
                </a>
              </li>
            ),
          )}
        </ul>
      ) : (
        <p className="small muted who-note">None yet. Each one shares nothing with this one.</p>
      )}
      {canAdd ? <AddOrganisation /> : null}
    </section>
  );
}
