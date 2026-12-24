// The finished page (PANT-3321): once the browser wizard has created a receptionist, the review gives way to a
// page that says it is ready, lists the few commands an operator needs next, and offers to talk to it at once
// (the "Try it now" conversation, PANT-3007). Every command is built from the receptionist's short name only.
import { Button } from '../components/Button';
import { TryIt } from './TryIt';

export const FINISHED_TITLE = 'Your receptionist is ready';
export const KEYS_TITLE = 'Your receptionist needs its keys';
export const TALK_LABEL = 'Talk to the receptionist';

export interface FinishedCommand {
  command: string;
  what: string;
}

/** The commands worth knowing right after setup, in the order they are usually needed. */
export function finishedCommands(slug: string, browserVoice: boolean, next: string | null): FinishedCommand[] {
  const commands: FinishedCommand[] = [
    { command: 'cardea start', what: 'runs the service, so it answers' },
    { command: `cardea talk ${slug}`, what: 'type to it in the terminal' },
  ];
  if (browserVoice) commands.push({ command: `cardea talk ${slug} --voice`, what: 'talk to it by voice in a browser' });
  commands.push(
    { command: 'cardea doctor', what: 'checks that everything it needs is in place' },
    { command: `cardea settings wizard ${slug}`, what: 'changes a setting later' },
  );
  if (next !== null && !commands.some((entry) => entry.command === next)) {
    commands.push({ command: next, what: 'what setup suggests next' });
  }
  return commands;
}

export interface FinishedProps {
  again?: () => void;
  slug: string;
  browserVoice: boolean;
  /** The `next` command the create call answered with, if any. */
  next: string | null;
  /** What setup said about the calendar (set up at the terminal, waiting for approval), one line each. */
  notes?: readonly string[];
  /** The commands that give the keys still missing, each once (PANT-3319): no key is ever typed here (D41). */
  keyCommands?: readonly string[];
}

export function Finished({ again, slug, browserVoice, next, notes = [], keyCommands = [] }: FinishedProps) {
  return (
    <section className="finished" aria-labelledby="finished-title">
      <h2 id="finished-title">{keyCommands.length > 0 ? KEYS_TITLE : FINISHED_TITLE}</h2>
      {keyCommands.length > 0 ? (
        <>
          <p>
            Do this first. In a terminal on the computer running Cardea, run each command and paste the key when asked.
          </p>
          <ul className="finished-commands" aria-label="Keys still needed">
            {keyCommands.map((command) => (
              <li key={command}>
                <code>{command}</code>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <p>
        <code>{slug}</code> is set up. These commands, in a terminal on this machine, are the ones you need next.
      </p>
      <ul className="finished-commands" aria-label="Commands">
        {finishedCommands(slug, browserVoice, next).map((entry) => (
          <li key={entry.command}>
            <code>{entry.command}</code> <span className="muted">{entry.what}</span>
          </li>
        ))}
      </ul>
      {notes.map((note) => (
        <p key={note} className="muted">
          {note}
        </p>
      ))}
      {again ? (
        <p>
          <Button variant="secondary" onClick={again}>
            Add another assistant or role
          </Button>
        </p>
      ) : null}
      <TryIt slug={slug} startLabel={TALK_LABEL} />
    </section>
  );
}
