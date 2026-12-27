// What is left before the receptionist can go live (PANT-3424), in the order it is done everywhere (PANT-3534): talk
// to it, customize it (optional, not counted), teach it, connect a calendar, give it a phone line, switch answering
// on. Each step goes to the screen that does it. The list goes when every step is done or the operator puts it away;
// it never repeats on a receptionist already set up.
import { Fragment, useEffect, useState } from 'react';
import { Link } from 'wouter';
import { type Connections, useConnections } from '../app/connections';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { CheckIcon } from '../components/icons';
import { CustomizeIt } from '../customize/CustomizeIt';
import { useKnower } from '../talk/knows';
import { KNOWLEDGE_PATH } from './Knowledge';
import { PHONE_PATH, reconfigurePath, SETTINGS_PATH } from './Settings';

export const NEXT_STEPS_KEY = 'cardea.ui.next-steps';

interface Step {
  done: boolean;
  title: string;
  about: string;
  /** Where the step is done. */
  go: { action: string; href: string };
}

function stepsOf(connections: Connections, talked: boolean, phone: boolean, borrows: boolean): Step[] {
  return [
    {
      done: talked,
      title: 'Talk to it',
      about: 'You play the caller, by voice or by typing. Nobody else hears it.',
      go: { action: 'Talk now', href: '/talk' },
    },
    {
      done: (connections.facts ?? 0) > 0 || borrows,
      title: 'Teach it',
      about: 'It reads your website and asks about the rest. You check everything before it uses it.',
      go: { action: 'Teach it', href: KNOWLEDGE_PATH },
    },
    {
      done: connections.has('booking'),
      title: 'Connect your calendar',
      about: 'Cal.com, Calendly or Google. It offers your free times; a picked time waits for your yes.',
      go: { action: 'Connect', href: reconfigurePath('booking') },
    },
    {
      done: phone,
      title: 'Give it a phone line',
      about: 'Buy a number or use one you have.',
      go: { action: 'Set up', href: PHONE_PATH },
    },
    {
      done: connections.answering,
      title: 'Switch answering on',
      about: 'Until then it answers nobody but you.',
      go: { action: 'Open', href: SETTINGS_PATH },
    },
  ];
}

function putAway(slug: string): boolean {
  try {
    return window.localStorage.getItem(`${NEXT_STEPS_KEY}.${slug}`) === 'hidden';
  } catch {
    return false;
  }
}

function useTalked(slug: string): boolean | null {
  const { client } = useServices();
  const [talked, setTalked] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    client.call('calls.list', { slug, limit: 1 }).then(
      (result) => live && result.kind === 'done' && setTalked(result.data.calls.length > 0),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [client, slug]);
  return talked;
}

/** Whether calls reach it. Where the phone page is not open to this session, a connected line counts. */
function usePhoneReady(slug: string): boolean | null {
  const { person } = useServices();
  const [ready, setReady] = useState<boolean | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    person.phoneLine(slug).then(
      (line) => live && setReady(line.ready || line.inside),
      () => live && setReady(null),
    );
    return () => {
      live = false;
    };
  }, [person, slug]);
  return ready ?? null;
}

/** The list as it stands: `undefined` while it is still read, `null` when it is not shown (done or put away). */
export type NextStepsState = { steps: Step[]; hide(): void } | null | undefined;

/** Whether "Get it ready" shows, and its steps. Home reads it once, so its title does not repeat the last step. */
export function useNextSteps(slug: string): NextStepsState {
  const connections = useConnections(slug);
  const talked = useTalked(slug);
  const phone = usePhoneReady(slug);
  // One that uses another receptionist's facts has been taught.
  const knower = useKnower(slug, connections?.facts === 0);
  const [hidden, setHidden] = useState(false);
  if (hidden || putAway(slug)) return null;
  if (!connections || talked === null) return undefined;
  const steps = stepsOf(connections, talked, phone ?? connections.has('channel'), knower?.uses === true);
  if (steps.every((step) => step.done)) return null;
  const hide = () => {
    try {
      window.localStorage.setItem(`${NEXT_STEPS_KEY}.${slug}`, 'hidden');
    } catch {
      // Storage refused (private mode): it goes for this visit only.
    }
    setHidden(true);
  };
  return { steps, hide };
}

/** "Get it ready", reading its own state. */
export function NextSteps({ slug }: { slug: string }) {
  return <NextStepsList slug={slug} state={useNextSteps(slug)} />;
}

/** "Get it ready" from a state already read (`useNextSteps`), as Home does. */
export function NextStepsList({ slug, state }: { slug: string; state: NextStepsState }) {
  if (!state) return null;
  const { steps, hide } = state;
  const next = steps.findIndex((step) => !step.done);
  const done = steps.filter((step) => step.done);
  return (
    <section className="card next-steps" aria-labelledby="next-steps-title">
      <div className="card-h">
        <h2 id="next-steps-title">Get it ready</h2>
        <Button variant="quiet" onClick={hide}>
          Hide this list
        </Button>
      </div>
      <p className="steps-done small muted">
        <progress value={done.length} max={steps.length} aria-label="Steps done" />
        <span>
          {done.length} of {steps.length} done
        </span>
        {done.length > 0 ? (
          <span className="steps-behind">
            <CheckIcon /> {done.map((step) => step.title).join(', ')}
          </span>
        ) : null}
      </p>
      <ol>
        {steps.map((step, index) => (
          <Fragment key={step.title}>
            {step.done ? null : (
              <li data-next={index === next ? 'yes' : undefined}>
                <span className="step-mark" aria-hidden="true" />
                <span className="step-text">
                  <strong>{step.title}</strong>
                  <span className="sr-only">, to do</span>
                  {index === next ? <span className="small muted">{step.about}</span> : null}
                </span>
                <Link href={step.go.href} className={index === next ? 'btn btn-primary' : 'btn btn-secondary'}>
                  {step.go.action}
                  <span className="sr-only">: {step.title}</span>
                </Link>
              </li>
            )}
            {index === 0 ? <CustomizeIt slug={slug} /> : null}
          </Fragment>
        ))}
      </ol>
    </section>
  );
}
