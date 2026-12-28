// The finished page (PANT-3321): once the browser wizard has created a receptionist, the review gives way to a
// page that says it is ready, names the pages an operator needs next (the commands sit closed under "At a terminal", PANT-3649), and offers to talk to it at once
// (the "Try it now" conversation, PANT-3007). Every command is built from the receptionist's short name only.
import { useEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import type { MadeRole } from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { useSelection, useServices } from '../app/services';
import { AtATerminal } from '../components/AtATerminal';
import { Button } from '../components/Button';
import { CONNECT_LABELS, type ConnectPart, connectHref } from '../screens/connect-next';
import { ApartList } from '../screens/WhatItDoes';
import { RULES_PATH } from '../screens/YourRules';
import { AdapterKeyForm } from '../setup/AdapterKeyForm';
import { ModelKeyForm } from '../setup/ModelKeyForm';
import { CallCard } from '../talk/CallCard';

export const FINISHED_TITLE = 'Ready to talk';
export const KEYS_TITLE = 'Made. It still needs a key';
export const MODEL_TITLE = 'Made. It needs an AI model before you can talk';
/** Shown by the disabled talk button while the model key is still missing (PANT-3411). */
export const TALK_NEEDS_KEY = 'Enter the key first';

/** The sections the page offers to connect first, right after the test talk (PANT-3459), in that order. */
const CONNECT_FIRST: readonly ConnectPart[] = ['integrations', 'phone'];

/**
 * The sections a setup left for later, by their skip question: skipped, or deferred by talking first (which defers
 * every section after the model without asking its skip question). The phone and the calendar among them are offered
 * first, right after the test talk; the titles of the rest are "What you left for later".
 */
export function leftForLater(
  steps: readonly { title: string; skipField?: string | undefined }[],
  answers: Readonly<Record<string, unknown>>,
): { connect: ConnectPart[]; later: string[] } {
  const deferred = steps.filter(
    (step) =>
      step.skipField !== undefined &&
      step.skipField !== '' &&
      step.skipField !== 'model.skip' &&
      (answers[step.skipField] === true || answers['talk.first'] === true),
  );
  const connect = CONNECT_FIRST.filter((part) => deferred.some((step) => step.skipField === `${part}.skip`));
  const later = deferred
    .filter((step) => !connect.some((part) => step.skipField === `${part}.skip`))
    .map((step) => step.title);
  return { connect, later };
}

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
  // "receptionist list" only lists what this page already names.
  if (next !== null && next !== 'cardea receptionist list' && !commands.some((entry) => entry.command === next)) {
    commands.push({ command: next, what: 'what setup suggests next' });
  }
  return commands;
}

/** A key still missing: the receptionist and adapter it belongs to and the command that gives it at a terminal. */
export interface MissingKey {
  adapter: string;
  command: string;
  /** The receptionist whose key it is; the page's own when left out. */
  slug?: string;
}

const NO_KEYS: readonly MissingKey[] = [];
/** A note about a change that waits, as setup words it, names the command that decides it. */
const WAITS = /cardea approve ([A-Za-z0-9_-]{16,64})/;

export interface FinishedProps {
  slug: string;
  browserVoice: boolean;
  /** The `next` command the create call answered with, if any. */
  next: string | null;
  /** What setup said about the calendar (set up at the terminal, waiting for approval), one line each. */
  notes?: readonly string[];
  /** The keys still missing (PANT-3319). Each is given on this page (D110, PANT-3412); the terminal is the second way. */
  keys?: readonly MissingKey[];
  /** Every role this setup made and who does it, the main one first (PANT-3395); empty for a plain one. */
  made?: readonly MadeRole[];
  later?: readonly string[];
  /** The phone and the calendar when they were left for later: offered first after the test talk (PANT-3459). */
  connect?: readonly ConnectPart[];
  modelSkipped?: boolean;
  /** The main assistant's name from the answers, used for a plain setup whose `made` list is empty. */
  assistant?: string | undefined;
  company?: string;
}

export function Finished({
  slug,
  browserVoice,
  next,
  notes = [],
  keys = NO_KEYS,
  made = [],
  later = [],
  connect = [],
  modelSkipped = false,
  assistant,
  company,
}: FinishedProps) {
  const { person } = useServices();
  const { select } = useSelection();
  const [modelReady, setModelReady] = useState(false);
  // The other keys given here, by their command (one command per receptionist and adapter).
  const [given, setGiven] = useState<ReadonlySet<string>>(new Set());
  // One key serves the whole install: every role made here uses it.
  // `undefined` while the provider list is on its way; `null` when no key here is a model's, or it cannot be read.
  const [checked, setChecked] = useState<string | null | undefined>(undefined);
  const modelAdapter = checked ?? null;
  useEffect(() => {
    if (keys.length === 0) return;
    let live = true;
    person.providers().then(
      (found) =>
        live && setChecked(keys.find((key) => found.some((one) => one.adapter === key.adapter))?.adapter ?? null),
      // The demo takes no keys and answers no provider list: nothing waits on a key there.
      () => live && setChecked(null),
    );
    return () => {
      live = false;
    };
  }, [person, keys]);
  const needsModelKey = !modelReady && modelAdapter !== null;
  // Until the model key is given there is nobody to talk to (PANT-3411). While the provider list is on its way, any
  // missing key may be the model's, so the talk waits for the answer.
  const modelKeyMissing = !modelReady && (checked === undefined ? keys.length > 0 : checked !== null);
  const otherKeys = keys
    .filter((key) => key.adapter !== modelAdapter)
    .filter((key, at, all) => all.findIndex((one) => one.command === key.command) === at);
  const needsKeys = needsModelKey || otherKeys.some((key) => !given.has(key.command));

  // The review and its button are gone: the title takes the focus, so it is read out and Tab goes on from here.
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus({ preventScroll: true }), []);

  return (
    <section className="finished" aria-labelledby="finished-title">
      <h2 id="finished-title" ref={title} tabIndex={-1}>
        {modelSkipped ? MODEL_TITLE : needsKeys ? KEYS_TITLE : FINISHED_TITLE}
      </h2>
      {made.length > 0 ? (
        <ul className="finished-commands" aria-label="What was made">
          {made.map((one) => (
            <li key={one.slug}>
              <strong>{one.role}</strong>
              {one.assistants.length > 0 ? `: ${one.assistants.join(', ')}` : null}{' '}
              <span className="small muted">
                (<code>{one.slug}</code>)
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <ApartList />
      {modelSkipped ? (
        <p>
          <Link href="/settings/reconfigure/llm" onClick={() => select(slug)}>
            Set up the AI model
          </Link>{' '}
          to start a test talk.
        </p>
      ) : null}
      {needsModelKey && modelAdapter ? (
        <>
          <p>
            A key is a password that lets Cardea use another company's service. Paste the one for your AI model here.
          </p>
          <ModelKeyForm adapter={modelAdapter} onReady={() => setModelReady(true)} />
        </>
      ) : null}
      {otherKeys.length > 0 ? (
        <>
          <p>
            Paste each key below. A key is a password that lets Cardea use another company's service: each box says what
            it is and where to get it.
          </p>
          <ul className="finished-keys" aria-label="Keys still needed">
            {otherKeys.map((key) => (
              <li key={key.command}>
                {key.adapter === '' ? (
                  <>
                    <p className="small">This key cannot be given on this page yet.</p>
                    <AtATerminal command={key.command} />
                  </>
                ) : (
                  <AdapterKeyForm
                    receptionist={key.slug ?? slug}
                    adapter={key.adapter}
                    command={key.command}
                    onStored={() => setGiven((now) => new Set([...now, key.command]))}
                  />
                )}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {modelSkipped ? null : modelKeyMissing ? (
        <p className="call-start">
          <Button className="btn-call" disabled>
            {TALK_NEEDS_KEY}
          </Button>
        </p>
      ) : (
        // Each assistant made here is somebody to call (PANT-3518), not a text box.
        <section className="call-cards" aria-label="Call your assistants">
          {(made.length > 0 ? made : [{ slug, role: '', assistants: assistant ? [assistant] : [] }]).map((one) => (
            <CallCard
              company={company}
              key={one.slug}
              slug={one.slug}
              name={
                one.assistants[0] ?? (one.slug === slug ? assistant : undefined) ?? (one.role || 'Your receptionist')
              }
              does={one.role || undefined}
            />
          ))}
        </section>
      )}
      {connect.length > 0 ? (
        <ul className="finished-connect" aria-label="Next">
          {connect.map((part) => (
            <li key={part}>
              <Link href={connectHref(part)} onClick={() => select(slug)}>
                {CONNECT_LABELS[part]}
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      {later.length > 0 ? (
        <>
          <h3>What you left for later</h3>
          <p>
            Open{' '}
            <Link href="/settings" onClick={() => select(slug)}>
              Settings
            </Link>{' '}
            and choose Connections when you are ready.
          </p>
          <ul aria-label="Left for later">
            {later.map((title) => (
              <li key={title}>{title}</li>
            ))}
          </ul>
        </>
      ) : null}
      <h3>Your rules</h3>
      <p>
        {/* PANT-3530: who always gets through, who never does, sellers, partners and how things reach you. */}
        <Link href={RULES_PATH} onClick={() => select(slug)}>
          Your rules
        </Link>{' '}
        sets who always gets through, who never does, what sellers hear and how calls reach you. It starts with sensible
        defaults.
      </p>
      <p>Call it from this page. Any setting can be changed later on the Settings page.</p>
      <AtATerminal>
        <p className="small muted">
          The same on this computer, for whoever prefers it. <code>{slug}</code> is the short name to use.
        </p>
        <ul className="finished-commands" aria-label="Commands">
          {finishedCommands(slug, browserVoice, next).map((entry) => (
            <li key={entry.command}>
              <code>{entry.command}</code> <span className="muted">{entry.what}</span>
            </li>
          ))}
        </ul>
      </AtATerminal>
      {notes.map((note) => {
        const waits = WAITS.exec(note)?.[1];
        return waits === undefined ? (
          <p key={note} className="muted">
            {note}
          </p>
        ) : (
          <ApproveHere key={note} id={waits} />
        );
      })}
    </section>
  );
}
