// Settings, "Voices and models" (PANT-3529): what each choice changes in plain words (sound, speed, cost, privacy)
// and what runs on this machine, with the receptionist's choice marked. Hearing a voice before switching is
// CharacterVoices (PANT-2918); a model on this machine can be timed with `where.model.check`. Switching opens the
// wizard step of that piece. The notes follow ADAPTER_NOTES in apps/receptionist/src/adapters/stack.ts.
import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { OperationError } from '../api/client';
import type { ModelCheck, SettingsView } from '../api/operations';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { CharacterVoices } from './CharacterVoices';
import { reconfigurePath, SETTINGS_PATH, WHERE_PATH } from './Settings';

export const VOICES_TITLE = 'Voices and models';
export const TIME_MODEL = 'Time my local model';
export const IN_USE = 'In use';

interface Choice {
  adapter: string;
  title: string;
  sound?: string;
  speed?: string;
  cost: string;
  privacy: string;
  /** True when it runs on this machine, with no provider in between. */
  here: boolean;
}

interface Piece {
  capability: string;
  title: string;
  about: string;
  choices: readonly Choice[];
}

const PIECES: readonly Piece[] = [
  {
    capability: 'llm',
    title: 'The model: how it thinks',
    about: 'Writes every reply. It decides how well the receptionist understands and how quickly it answers.',
    choices: [
      {
        adapter: 'llm.google',
        title: 'Google Gemini',
        speed: 'Fast.',
        cost: 'The lowest per call of the online models, billed by Google to your key.',
        privacy: 'Google receives the conversation as text.',
        here: false,
      },
      {
        adapter: 'llm.openai',
        title: 'OpenAI',
        speed: 'Fast.',
        cost: 'Low per call with the mini model, billed by OpenAI to your key.',
        privacy: 'OpenAI receives the conversation as text.',
        here: false,
      },
      {
        adapter: 'llm.anthropic',
        title: 'Anthropic Claude',
        speed: 'Fast with the smallest model.',
        cost: 'Higher per call, billed by Anthropic to your key.',
        privacy: 'Anthropic receives the conversation as text.',
        here: false,
      },
      {
        adapter: 'llm.openai-compatible',
        title: 'A model on your own computer',
        speed:
          'Depends on its hardware. Callers need the first words within 1.5 seconds; a slower model makes them wait.',
        cost: 'Nothing per call.',
        privacy: 'The text stays on your machine (Ollama, for example, at http://localhost:11434/v1).',
        here: true,
      },
    ],
  },
  {
    capability: 'voice_runtime',
    title: 'The voice on calls: how it hears and speaks',
    about: 'Turns the caller’s speech into text and the replies into speech while the call is live.',
    choices: [
      {
        adapter: 'voice_runtime.carrier_speech',
        title: 'The phone company speaks',
        sound: 'The phone company’s voices.',
        speed: 'The quickest to set up; its own speech adds a delay Cardea cannot tune.',
        cost: 'Billed by the phone company per call-minute.',
        privacy: 'The phone company hears and transcribes the call. Nothing runs on this machine.',
        here: false,
      },
      {
        adapter: 'voice_runtime.gemini_live',
        title: 'Gemini Live',
        sound: 'Google’s live voices.',
        speed: 'Low delay. Plivo lines only.',
        cost: 'Google bills the audio per minute; a three-minute call is a few cents.',
        privacy: 'Google hears the callers. Cardea checks every word before the caller hears it.',
        here: false,
      },
      {
        adapter: 'voice_runtime.livekit',
        title: 'LiveKit voice',
        sound: 'The voice of its speech provider: OpenAI, or a speech server of your own.',
        speed: 'Low delay. The browser and Plivo lines.',
        cost: 'Speech billed per minute by OpenAI; nothing with a speech server of your own.',
        privacy:
          'Runs a LiveKit server on this machine. OpenAI receives the audio, unless the speech server is your own: then no audio leaves your machines.',
        here: true,
      },
    ],
  },
  {
    capability: 'tts',
    title: 'The voice of replies',
    about: 'Speaks the replies where a channel plays finished audio, and on a Plivo line instead of the voice above.',
    choices: [
      {
        adapter: 'tts.openai',
        title: 'An OpenAI voice',
        sound: 'One of OpenAI’s voices; hear them below.',
        cost: 'Billed per character spoken.',
        privacy: 'OpenAI receives the text of each reply.',
        here: false,
      },
      {
        adapter: 'tts.google',
        title: 'A Google Gemini voice',
        sound: 'One of Google’s voices; hear them below.',
        cost: 'Billed per character spoken.',
        privacy: 'Google receives the text of each reply.',
        here: false,
      },
    ],
  },
  {
    capability: 'stt',
    title: 'Hearing the caller',
    about: 'Turns what callers say on a Plivo line into text, when the voice above does not.',
    choices: [
      {
        adapter: 'stt.deepgram',
        title: 'Deepgram',
        cost: 'Billed per minute heard.',
        privacy: 'Deepgram hears the caller.',
        here: false,
      },
    ],
  },
];

const words = (error: unknown) => (error instanceof OperationError ? error.message : 'That did not work. Try again.');

function ChoiceRow({ choice, chosen }: { choice: Choice; chosen: boolean }) {
  return (
    <li className="stack">
      <h4>
        {choice.title}
        {chosen ? <span className="tag"> · {IN_USE}</span> : null}
        {choice.here ? <span className="muted"> · runs on your machine</span> : null}
      </h4>
      <dl className="small">
        {choice.sound ? (
          <>
            <dt>Sound</dt>
            <dd>{choice.sound}</dd>
          </>
        ) : null}
        {choice.speed ? (
          <>
            <dt>Speed</dt>
            <dd>{choice.speed}</dd>
          </>
        ) : null}
        <dt>Cost</dt>
        <dd>{choice.cost}</dd>
        <dt>Privacy</dt>
        <dd>{choice.privacy}</dd>
      </dl>
    </li>
  );
}

function TimeModel({ slug }: { slug: string }) {
  const { client } = useServices();
  const [check, setCheck] = useState<ModelCheck>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const time = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      const result = await client.call('where.model.check', { slug });
      if (result.kind === 'done') setCheck(result.data);
    } catch (error) {
      setProblem(words(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="stack">
      <Button variant="secondary" onClick={() => void time()} disabled={busy}>
        {busy ? 'Timing…' : TIME_MODEL}
      </Button>
      {problem ? <p role="alert">{problem}</p> : null}
      {check ? (
        <StatusLine
          tone={check.result === 'ok' ? 'ok' : check.result === 'slow' || check.result === 'failed' ? 'bad' : 'info'}
        >
          {check.lines.join(' ')}
        </StatusLine>
      ) : null}
    </div>
  );
}

export function VoicesAndModels({ slug }: { slug: string }) {
  const { client } = useServices();
  const [chosen, setChosen] = useState<SettingsView['adapters']>();

  useEffect(() => {
    const controller = new AbortController();
    client
      .call('settings.show', { slug }, { signal: controller.signal })
      .then((result) => {
        if (result.kind === 'done' && !controller.signal.aborted) setChosen(result.data.adapters);
      })
      // Without it the choices are still explained; only the "In use" marks are missing.
      .catch(() => undefined);
    return () => controller.abort();
  }, [client, slug]);

  const inUse = (capability: string) => chosen?.find((one) => one.capability === capability)?.adapter ?? null;

  return (
    <section aria-labelledby="screen-title" className="settings-screen">
      <h1 id="screen-title">{VOICES_TITLE}</h1>
      <p>
        What each choice changes for {slug}: how it sounds, how fast it answers, what it costs and who hears the call.
        Each provider bills your own key, wherever Cardea runs (<Link href={WHERE_PATH}>Where it runs</Link>). Nothing
        leaves your machines only when the model, the voice and every other part run there. A phone company or an online
        calendar always sees its part.
      </p>
      {PIECES.map((piece) => {
        const current = inUse(piece.capability);
        return (
          <section key={piece.capability} className="card" aria-labelledby={`piece-${piece.capability}`}>
            <h2 id={`piece-${piece.capability}`}>{piece.title}</h2>
            <p>{piece.about}</p>
            {chosen && current === null ? <p className="muted">None is chosen.</p> : null}
            <ul className="stack">
              {piece.choices.map((choice) => (
                <ChoiceRow key={choice.adapter} choice={choice} chosen={choice.adapter === current} />
              ))}
            </ul>
            {piece.capability === 'llm' && current === 'llm.openai-compatible' ? <TimeModel slug={slug} /> : null}
            <p>
              <Link href={reconfigurePath(piece.capability)}>Switch</Link>{' '}
              <span className="small muted">
                (or{' '}
                <code>
                  cardea settings wizard {slug} {piece.capability}
                </code>
                )
              </span>
            </p>
          </section>
        );
      })}
      <section className="card" aria-label="Hear a voice before switching">
        <CharacterVoices slug={slug} />
      </section>
      <p>
        <Link href={SETTINGS_PATH}>Back to Settings</Link>
      </p>
    </section>
  );
}
