// What is left before the receptionist can go live (PANT-3424), in the order it is done everywhere (PANT-3534): talk
// to it, make it yours (optional), teach it, connect a calendar, give it a phone line, switch answering on. Each step
// goes to the screen that does it; teaching has no screen yet, so it shows the command. The list goes when every
// step that is not optional is done or the operator puts it away; it never repeats on a receptionist already set up.
import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { type Connections, useConnections } from '../app/connections';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { CheckIcon } from '../components/icons';
import { PHONE_PATH, reconfigurePath, SETTINGS_PATH } from './Settings';

export const NEXT_STEPS_KEY = 'cardea.ui.next-steps';

/** How a receptionist learns what it may say: drafts from a page or a file, which you check before it uses them. */
export const teachCommand = (slug: string) => `cardea knowledge draft ${slug} --from <your web page or a file>`;

interface Step {
  done: boolean;
  title: string;
  about: string;
  /** Not counted in what is left. */
  optional?: true;
  /** Where the step is done; a step with no screen shows `command` instead. */
  go: { action: string; href: string } | { command: string };
}

function stepsOf(slug: string, connections: Connections, talked: boolean, phone: boolean): Step[] {
  return [
    {
      done: talked,
      title: 'Talk to it',
      about: 'You play the caller, by voice or by typing. Nobody else hears it.',
      go: { action: 'Talk now', href: '/talk' },
    },
    {
      done: connections.has('character'),
      title: 'Make it yours',
      about: 'Give it a face and a voice. You can leave this for later.',
      optional: true,
      go: { action: 'Choose', href: '/characters' },
    },
    {
      done: (connections.facts ?? 0) > 0,
      title: 'Teach it',
      about: 'It answers from what you checked. Run this in the terminal, then check the list it makes:',
      go: { command: teachCommand(slug) },
    },
    {
      done: connections.has('booking'),
      title: 'Connect your calendar',
      about: 'It offers your free times. A picked time waits for your yes.',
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

export function NextSteps({ slug }: { slug: string }) {
  const connections = useConnections(slug);
  const talked = useTalked(slug);
  const phone = usePhoneReady(slug);
  const [hidden, setHidden] = useState(false);
  if (!connections || talked === null || hidden || putAway(slug)) return null;
  const steps = stepsOf(slug, connections, talked, phone ?? connections.has('channel'));
  const counted = steps.filter((step) => !step.optional);
  const left = counted.filter((step) => !step.done).length;
  if (left === 0) return null;
  const next = steps.findIndex((step) => !step.done && !step.optional);
  const hide = () => {
    try {
      window.localStorage.setItem(`${NEXT_STEPS_KEY}.${slug}`, 'hidden');
    } catch {
      // Storage refused (private mode): it goes for this visit only.
    }
    setHidden(true);
  };
  return (
    <section className="card next-steps" aria-labelledby="next-steps-title">
      <div className="card-h">
        <h2 id="next-steps-title">Get it ready</h2>
        <span className="small muted">
          {counted.length - left} of {counted.length} done
        </span>
      </div>
      <ol>
        {steps.map((step, index) => (
          <li key={step.title} data-done={step.done ? 'yes' : 'no'} data-next={index === next ? 'yes' : undefined}>
            <span className="step-mark" aria-hidden="true">
              {step.done ? <CheckIcon /> : index + 1}
            </span>
            <span className="step-text">
              <strong>{step.title}</strong>
              {step.optional ? <span className="small muted"> (optional)</span> : null}
              <span className="sr-only">{step.done ? ', done' : ', to do'}</span>
              {step.done ? null : <span className="small muted">{step.about}</span>}
              {step.done || !('command' in step.go) ? null : <code className="step-command">{step.go.command}</code>}
            </span>
            {step.done || 'command' in step.go ? null : (
              <Link href={step.go.href} className={index === next ? 'btn btn-primary' : 'btn btn-secondary'}>
                {step.go.action}
                <span className="sr-only">: {step.title}</span>
              </Link>
            )}
          </li>
        ))}
      </ol>
      <Button variant="quiet" onClick={hide}>
        Hide this list
      </Button>
    </section>
  );
}
