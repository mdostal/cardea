// First words (PANT-3609, D136): what the assistant says first on a call and in a meeting, chosen here, heard before
// it is saved. Saying at once that it is automated is a switch, off unless somebody turns it on; asked, it always says
// so, and a recording is always announced, whatever the line. Each line is a setting of the receptionist, so it holds
// for whoever answers: {name} and {answers_for} are filled in by the server.
import { useCallback, useEffect, useId, useState } from 'react';
import { OperationError } from '../api/client';
import { untrustedAt } from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { useServices } from '../app/services';
import { fillAnswersFor, spokenName } from '../app/whom';
import { Button } from '../components/Button';
import { Loading } from '../components/Loading';
import { StatusLine } from '../components/StatusLine';
import { Fold, useUnsaved } from './Fold';

const SAYS_AUTOMATED = 'I am an automated assistant.';
export const LINE_MAX = 300;

type Where = 'calls' | 'meetings' | 'asked';

const WORDS: Record<Where, { setting: string; title: string; own: string }> = {
  calls: { setting: 'calls.opening_line', title: 'On a call', own: 'What it says first' },
  meetings: { setting: 'meetings.opening_line', title: 'In a meeting', own: 'What it says first' },
  asked: {
    setting: 'calls.person_answer',
    title: 'If somebody asks whether it is a real person',
    own: 'What it answers',
  },
};

/** The ready-made lines; the first is the default. */
export function readyLines(where: Where, inside: boolean): readonly string[] {
  if (where === 'asked') {
    return [
      "No, I'm not a person. I'm {name}, an AI assistant for {answers_for}. How can I help?",
      "I'm not a person, no, but I can sort most things out for you. What do you need?",
      "Not a person, no. I'm {name}. If you would rather speak to somebody here, I can take a message for them.",
    ];
  }
  if (where === 'meetings') {
    return ['Hello, this is {name} with {answers_for}.', 'Hi, {name} here from {answers_for}. Good to meet you.'];
  }
  return inside
    ? [
        'Hello, this is {name} with {answers_for}. What can I do for you?',
        'Hi, {name} here. What do you need?',
        'Hey, it is {name}. What are we working on?',
      ]
    : [
        'Hello, this is {name} with {answers_for}. Who am I speaking with?',
        'Thanks for calling {answers_for}, this is {name}. How can I help?',
        'Hi, {name} here at {answers_for}. What can I do for you?',
      ];
}

/** `line` with or without the sentence that says it is automated, right after its first sentence. */
export function withAutomated(line: string, on: boolean): string {
  const without = line.replace(SAYS_AUTOMATED, '').replace(/ {2,}/g, ' ').trim();
  if (!on) return without;
  const end = without.search(/[.!?](?:\s|$)/);
  return end === -1
    ? `${without}. ${SAYS_AUTOMATED}`
    : `${without.slice(0, end + 1)} ${SAYS_AUTOMATED}${without.slice(end + 1)}`;
}

export const heard = (line: string, name: string, company: string): string =>
  fillAnswersFor(line, spokenName(company)).replaceAll('{name}', name);

interface PartProps {
  slug: string;
  /** The assistant's name as the page has it now. */
  name: string;
  /** A role for the team opens with an offer of help. */
  inside: boolean;
  /** Plays a line in the voice chosen on the page; absent when no voice can be heard yet. */
  hear?: { at: string | null; state: string; play(key: string, text: string): void };
}

export function FirstWordsPart(props: PartProps) {
  const { client } = useServices();
  const { slug } = props;
  const [stored, setStored] = useState<Record<Where, string>>();
  const [company, setCompany] = useState('');
  const [problem, setProblem] = useState<string>();
  // Each line as it stands on the page, for the closed part and the save box.
  const [now, setNow] = useState<Partial<Record<Where, { line: string; unsaved: boolean }>>>({});
  const tell = useCallback(
    (where: Where, line: string, unsaved: boolean) => setNow((all) => ({ ...all, [where]: { line, unsaved } })),
    [],
  );
  useUnsaved(
    'words',
    Object.values(now).some((one) => one.unsaved),
  );

  const load = useCallback(async () => {
    try {
      const [shown, list] = await Promise.all([
        client.call('settings.show', { slug }),
        client.call('receptionist.list', {}),
      ]);
      if (shown.kind !== 'done') return;
      const at = (setting: string) => String(shown.data.settings.find((row) => row.setting === setting)?.value ?? '');
      setStored({
        calls: at(WORDS.calls.setting),
        meetings: at(WORDS.meetings.setting),
        asked: at(WORDS.asked.setting),
      });
      if (list.kind === 'done') {
        const i = list.data.receptionists.findIndex((one) => one.slug === slug);
        setCompany(untrustedAt(list.untrusted, `receptionists[${i}].brand`)?.text ?? slug);
      }
    } catch (error) {
      setProblem(error instanceof OperationError ? error.message : 'Could not read its first words. Try again.');
    }
  }, [client, slug]);
  useEffect(() => void load(), [load]);

  return (
    <Fold part="words" title="First words" now={now.calls?.line}>
      <section className="custom-part" aria-labelledby="words-title">
        <header>
          <h2 id="words-title">First words</h2>
          <p className="muted">
            What people hear when it answers, and when they ask what it is. If calls are recorded, it says so as well.
            Greetings that are switched on below are said in place of the first two.
          </p>
        </header>
        {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
        {stored ? (
          (Object.keys(WORDS) as Where[]).map((where) => (
            <Line
              key={`${where}:${stored[where]}`}
              {...props}
              where={where}
              stored={stored[where]}
              company={company}
              onSaved={() => void load()}
              tell={tell}
            />
          ))
        ) : problem ? null : (
          <Loading what="its first words" />
        )}
      </section>
    </Fold>
  );
}

function Line({
  slug,
  name,
  inside,
  hear,
  where,
  stored,
  company,
  onSaved,
  tell,
}: PartProps & {
  where: Where;
  stored: string;
  company: string;
  onSaved(): void;
  tell(where: Where, line: string, unsaved: boolean): void;
}) {
  const { client } = useServices();
  const base = useId();
  const ready = readyLines(where, inside);
  const [first = ''] = ready;
  const now = stored === '' || stored === 'default' ? first : stored;
  const plain = where === 'asked' ? now : withAutomated(now, false);
  const [automated, setAutomated] = useState(where !== 'asked' && now.includes(SAYS_AUTOMATED));
  const [picked, setPicked] = useState(ready.includes(plain) ? plain : null);
  const [own, setOwn] = useState(ready.includes(plain) ? '' : plain);
  const [approval, setApproval] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const chosen = picked ?? own.replace(/\s+/g, ' ').trim();
  const line = chosen === '' ? '' : where === 'asked' ? chosen : withAutomated(chosen, automated);
  const same = line === now;
  const tooLong = line.length > LINE_MAX;
  const says = heard(line, name, company);
  useEffect(() => tell(where, says, !same), [tell, where, says, same]);
  const change = (update: () => void) => {
    setSaved(false);
    setApproval(null);
    update();
  };
  const play = (key: string, text: string, label: string) =>
    hear ? (
      <Button variant="quiet" aria-label={`${label}: hear it`} onClick={() => hear.play(key, text)}>
        {hear.at === key && hear.state !== 'idle' ? 'Stop' : 'Hear it'}
      </Button>
    ) : null;

  const save = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const value = line === first ? 'default' : line;
      const result = await client.call('settings.set', { slug, key: WORDS[where].setting, value });
      if (result.kind === 'pending_approval') setApproval(result.approval.id);
      else done();
    } catch (error) {
      setProblem(error instanceof OperationError ? error.message : 'Could not save it. Try again.');
    } finally {
      setBusy(false);
    }
  };
  const done = () => {
    setApproval(null);
    setSaved(true);
    onSaved();
  };

  return (
    <div className="first-words">
      <fieldset disabled={approval !== null}>
        <legend>{WORDS[where].title}</legend>
        {ready.map((one, i) => (
          <div className="first-words-row" key={one}>
            <label className="choice">
              <input
                type="radio"
                name={`${base}-line`}
                checked={picked === one}
                onChange={() => change(() => setPicked(one))}
              />
              <span>{heard(withAutomated(one, automated), name, company)}</span>
            </label>
            {play(`words:${where}:${i}`, heard(withAutomated(one, automated), name, company), `Line ${i + 1}`)}
          </div>
        ))}
        <div className="first-words-row">
          <label className="choice">
            <input
              type="radio"
              name={`${base}-line`}
              checked={picked === null}
              onChange={() => change(() => setPicked(null))}
            />
            <span>My own words</span>
          </label>
          {picked === null && line !== '' ? play(`words:${where}:own`, heard(line, name, company), 'My own') : null}
        </div>
        {picked === null ? (
          <label className="field">
            <span>{WORDS[where].own}</span>
            <textarea
              rows={2}
              maxLength={LINE_MAX}
              value={own}
              placeholder={heard(first, name, company)}
              onChange={(event) => change(() => setOwn(event.target.value))}
            />
            <span className="small muted">
              Write <code>{'{name}'}</code> for its name, so the line stays right when another assistant answers.
            </span>
          </label>
        ) : null}
        {where === 'asked' ? (
          <p className="small muted">
            Said only when somebody asks. Your own words must say that it is not a person: it never claims to be one.
          </p>
        ) : (
          <label className="custom-switch">
            <input
              type="checkbox"
              checked={automated}
              onChange={(event) => change(() => setAutomated(event.target.checked))}
            />
            <span>
              <strong>Also say that it is an automated assistant</strong>
              <span className="small muted">
                Off unless you turn it on. When someone asks, it always tells the truth. Some places want it said up
                front.
              </span>
            </span>
          </label>
        )}
      </fieldset>
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      {approval ? (
        <ApproveHere
          id={approval}
          label={where === 'asked' ? 'its answer to that question' : `first words, ${WORDS[where].title.toLowerCase()}`}
          onApproved={done}
          onRefused={() => setApproval(null)}
        />
      ) : same ? (
        saved ? (
          <StatusLine tone="ok">Saved. The next one hears it.</StatusLine>
        ) : null
      ) : (
        <div className="row">
          <Button disabled={busy || line === '' || tooLong} onClick={() => void save()}>
            {busy ? 'Saving...' : where === 'asked' ? 'Use this answer' : 'Use this line'}
          </Button>
        </div>
      )}
    </div>
  );
}
