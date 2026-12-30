// "Your receptionist" (PANT-3527): one receptionist to begin with, already drafted from the company, how it would
// answer the likeliest caller (heard only on a press), and three direct questions: emergencies, private matters and
// what it must never say. The answers go into its playbook once it is made, as an approval. Characters come later.
import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { OperationError } from '../../api/client';
import { useServices } from '../../app/services';
import { isPersonal, personOf, spokenName } from '../../app/whom';
import { Button } from '../../components/Button';
import { StatusLine } from '../../components/StatusLine';
import { UntrustedText } from '../../components/UntrustedText';
import { OpeningChoice } from '../../customize/OpeningChoice';
import { Working } from '../../talk/Listening';
import { type ChatView, viewOf } from '../view';
import { FIRST_MANNER, FIRST_NAME, SECOND_NAME, suggest } from './draft';
import { FIRST_VOICES, useSpoken } from './speak';
import { COMPANY_PATH, likeliestCall, NEXT_ONE, TALK_PATH, useFirst } from './state';

export const HEAR_IT = 'Hear it';

const failure = (error: unknown) =>
  error instanceof OperationError ? error.message : 'Cardea could not be reached. Try again.';

export function ReceptionistPlace() {
  const { client } = useServices();
  const { state, change } = useFirst();
  const spoken = useSpoken();
  const [chat, setChat] = useState<ChatView | null>(null);
  const [error, setError] = useState<string | null>(null);

  /** Opens the draft of a receptionist with something in it; `fresh` for one more. */
  async function draft(fresh: boolean, live = true) {
    const opened = await client.call('setup.chat.start', fresh ? { fresh } : {});
    if (opened.kind !== 'done') return;
    const view = await suggest(client, viewOf(opened.data, opened.untrusted), {
      company: state.company,
      ...(fresh ? { name: SECOND_NAME } : {}),
    });
    change({ chat: view.id, ...(view.id === state.chat ? {} : NEXT_ONE) });
    if (live) setChat(view);
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: the draft is opened, and suggested, once
  useEffect(() => {
    let live = true;
    (async () => {
      // Coming back: the draft it was, also once it is made.
      const held = state.chat
        ? await client.call('setup.chat.show', { chat_id: state.chat }).catch((caught) => {
            if (caught instanceof OperationError && caught.code === 'invalid_input') return null;
            throw caught;
          })
        : null;
      const before = held?.kind === 'done' ? viewOf(held.data, held.untrusted) : null;
      if (before && before.state !== 'dropped') {
        const view = await suggest(client, before, { company: state.company });
        if (live) setChat(view);
        return;
      }
      await draft(false, live);
    })().catch((caught) => live && setError(failure(caught)));
    return () => {
      live = false;
    };
  }, [client]);

  const assistant = chat?.assistants[0];
  const name = assistant?.name?.text ?? FIRST_NAME;
  const manner = assistant?.manner?.text ?? FIRST_MANNER;
  const company = chat?.company?.text ?? state.company;
  const sketch = likeliestCall(company, name, state.facts, state.opening);
  const save = (field: 'name' | 'manner', value: string) => {
    if (!chat || !assistant || chat.state !== 'open' || value.trim() === '') return;
    client
      .call('setup.chat.edit', { chat_id: chat.id, what: 'assistant', id: assistant.id, [field]: value.trim() })
      .then((res) => res.kind === 'done' && setChat(viewOf(res.data, res.untrusted)))
      .catch((caught) => setError(failure(caught)));
  };

  if (chat === null) {
    return error ? <StatusLine tone="bad">{error}</StatusLine> : <Working>Drafting your receptionist...</Working>;
  }
  const made = chat.state === 'done';
  return (
    <section aria-labelledby="receptionist-title" className="first-place">
      <h2 id="receptionist-title">Your receptionist</h2>
      {error ? <StatusLine tone="bad">{error}</StatusLine> : null}
      <p>
        One receptionist to begin with. It answers the people who call
        {company && personOf(company) !== '' ? ` ${spokenName(company)}` : ' you'}, and helps them or takes a message.
      </p>
      <div className="card first-who">
        <label>
          Name
          <input
            className="field"
            key={`n-${name}`}
            defaultValue={name}
            maxLength={60}
            disabled={made}
            onBlur={(event) => event.target.value !== name && save('name', event.target.value)}
          />
        </label>
        <label>
          How it sounds
          <input
            className="field"
            key={`m-${manner}`}
            defaultValue={manner}
            maxLength={120}
            disabled={made}
            onBlur={(event) => event.target.value !== manner && save('manner', event.target.value)}
          />
        </label>
        {made ? (
          <div className="first-actions">
            <p className="small muted">{name} is made. Change it on the Assistants page.</p>
            <Button variant="secondary" onClick={() => void draft(true).catch((caught) => setError(failure(caught)))}>
              Draft another one
            </Button>
          </div>
        ) : (
          <OpeningChoice
            value={state.opening}
            name={name}
            company={company}
            onChange={(opening) => change({ opening })}
          />
        )}
      </div>
      <h3>How {name} would answer</h3>
      <div className="card first-sketch">
        <p className="bubble">
          <span className="small muted">Caller</span>
          {sketch.caller}
        </p>
        <div className="bubble bubble-own">
          <span className="small muted">{name}</span>
          <p>{sketch.greeting}</p>
          {sketch.fact ? <UntrustedText source="party" label="From your site" said="" text={sketch.fact.body} /> : null}
          <p>{sketch.close}</p>
        </div>
        <Button
          variant="secondary"
          onClick={() => {
            spoken.begin();
            // Apart: a sample holds a short line only, and each is asked for at once.
            for (const line of [sketch.greeting, sketch.fact?.body ?? '', sketch.close]) spoken.say(line, FIRST_VOICES);
          }}
        >
          {HEAR_IT}
        </Button>
        {state.facts.length === 0 && !isPersonal(company) ? (
          <p className="small muted">
            It knows nothing about the company yet. <Link href={COMPANY_PATH}>Give it your web address</Link>.
          </p>
        ) : null}
      </div>
      <h3>Three things to settle now</h3>
      <div className="first-rules">
        <label>
          What counts as an emergency, and what should it do then?
          <textarea
            className="field"
            rows={2}
            placeholder="For example: a leak or no heating. Put them through to me at once."
            value={state.urgent}
            onChange={(event) => change({ urgent: event.target.value })}
          />
        </label>
        <label>
          What is private, and how should it handle a caller who asks?
          <textarea
            className="field"
            rows={2}
            placeholder="For example: my calendar and who our customers are. Say you cannot share it and take a message."
            value={state.privately}
            onChange={(event) => change({ privately: event.target.value })}
          />
        </label>
        <label>
          What must it never say?
          <textarea
            className="field"
            rows={2}
            placeholder="For example: a fixed price, or a promise about a date."
            value={state.never}
            onChange={(event) => change({ never: event.target.value })}
          />
        </label>
        <p className="small muted">These guide how it handles a call. It never reads them out.</p>
      </div>
      <p className="small muted">Later you can give {name} a face, a voice and a manner. Nothing to choose today.</p>
      <Link href={TALK_PATH} className="btn btn-primary">
        Next: talk to {name}
      </Link>
    </section>
  );
}
