// Settings, "How it runs" (PANT-3529, PANT-3629, PANT-3646): who runs the call, who answers the phone, then what each choice changes in plain words (sound, speed, cost, privacy)
// and what runs on this machine, with the receptionist's choice marked. Hearing a voice before switching is
// CharacterVoices (PANT-2918); a model on this machine can be timed with `where.model.check`. Switching opens the
// wizard step of that piece. The notes follow ADAPTER_NOTES in apps/receptionist/src/adapters/stack.ts.
import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { OperationError } from '../api/client';
import type { ModelCheck, SettingsView } from '../api/operations';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { OnThisPage } from '../components/OnThisPage';
import { StatusLine } from '../components/StatusLine';
import { ThinkingPart } from '../thinking/ThinkingPart';
import { CharacterVoices } from './CharacterVoices';
import { reconfigurePath, SETTINGS_PATH, WHERE_PATH } from './Settings';
import { WHO_ANSWERS_TITLE, WhoAnswers } from './WhoAnswers';

export const VOICES_TITLE = 'How it runs';
export const TIME_MODEL = 'Time my local model';
export const IN_USE = 'In use';
export const PLANNED = 'Planned';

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
        adapter: 'voice_runtime.xai_live',
        title: 'xAI live voice',
        sound: 'xAI’s voices, such as Ara.',
        speed: 'The quickest to answer, under a second. Plivo lines only.',
        cost: 'xAI bills about 8 cents a minute.',
        privacy: 'xAI hears the callers. Cardea checks every word before the caller hears it.',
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
        cost: 'Billed by the length of what it says.',
        privacy: 'OpenAI receives the text of each reply.',
        here: false,
      },
      {
        adapter: 'tts.google',
        title: 'A Google Gemini voice',
        sound: 'One of Google’s voices; hear them below.',
        cost: 'Billed by the length of what it says.',
        privacy: 'Google receives the text of each reply.',
        here: false,
      },
      {
        adapter: 'tts.xai',
        title: 'An xAI voice',
        sound: 'One of xAI’s voices, such as Ara; hear them below.',
        cost: 'Billed by the length of what it says.',
        privacy: 'xAI receives the text of each reply.',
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
      {
        adapter: 'stt.google',
        title: 'Google',
        cost: 'Billed by the audio heard, on your Google key.',
        privacy: 'Google hears the caller.',
        here: false,
      },
    ],
  },
];

/**
 * Who runs the call (D138): Cardea does today, and the others keep its memory, rules and notes around a voice agent or
 * a phone system somebody already has. A planned one says so and cannot be chosen.
 */
const RUNNERS: readonly { title: string; planned: boolean; good: string; less: string; hears: string }[] = [
  {
    title: 'Cardea',
    planned: false,
    good: 'Your facts, rules and memory decide every answer, and each reply is checked before it is spoken.',
    less: 'Takes about 3 seconds to answer. A quicker model below shortens that.',
    hears: 'The companies you choose below.',
  },
  {
    title: 'A live voice agent, such as xAI',
    planned: true,
    good: 'Answers in under a second and sounds the most natural.',
    less: 'It is freer with what it says, so it has to pass Cardea’s safety test first.',
    hears: 'That one company hears the whole call.',
  },
  {
    title: 'An agent you already have',
    planned: true,
    good: 'Keep what you built with Plivo, Vapi or ElevenLabs. Cardea adds memory, notes and follow-up. Retell can be chosen below.',
    less: 'Its own rules apply during the call.',
    hears: 'The company your agent is with.',
  },
  {
    title: 'Your phone system or call centre',
    planned: true,
    good: 'Your lines and people stay as they are. Cardea takes the calls you send it, or takes notes.',
    less: 'Somebody has to set up the hand-over in that system.',
    hears: 'Your phone company, then the companies you choose below.',
  },
];

function WhoRuns() {
  return (
    <section className="card" aria-labelledby="piece-runner">
      <h2 id="piece-runner">Who runs the call</h2>
      <p>Whoever runs it, Cardea keeps the memory, the notes and what happens next.</p>
      <div className="table-scroll choices">
        <table>
          <thead>
            <tr>
              <th scope="col">Choice</th>
              <th scope="col">Good for</th>
              <th scope="col">Less good</th>
              <th scope="col">Who hears the call</th>
            </tr>
          </thead>
          <tbody>
            {RUNNERS.map((one) => (
              <tr key={one.title} data-current={one.planned ? undefined : 'yes'}>
                <th scope="row">
                  {one.title}
                  {one.planned ? <span className="badge">{PLANNED}</span> : <span className="badge ok">{IN_USE}</span>}
                </th>
                <td data-label="Good for">{one.good}</td>
                <td data-label="Less good">{one.less}</td>
                <td data-label="Who hears the call">{one.hears}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const words = (error: unknown) => (error instanceof OperationError ? error.message : 'That did not work. Try again.');

/** The choices of one piece side by side, the one in use first said and marked. */
function Choices({ piece, current }: { piece: Piece; current: string | null }) {
  const sound = piece.choices.some((one) => one.sound);
  const speed = piece.choices.some((one) => one.speed);
  return (
    <div className="table-scroll choices">
      <table>
        <thead>
          <tr>
            <th scope="col">Choice</th>
            {sound ? <th scope="col">Sound</th> : null}
            {speed ? <th scope="col">Speed</th> : null}
            <th scope="col">Cost</th>
            <th scope="col">Privacy</th>
          </tr>
        </thead>
        <tbody>
          {piece.choices.map((choice) => (
            <tr key={choice.adapter} data-current={choice.adapter === current ? 'yes' : undefined}>
              <th scope="row">
                {choice.title}
                {choice.adapter === current ? <span className="badge ok">{IN_USE}</span> : null}
                {choice.here ? <span className="small muted">Runs on your machine</span> : null}
              </th>
              {sound ? <td data-label="Sound">{choice.sound ?? ''}</td> : null}
              {speed ? <td data-label="Speed">{choice.speed ?? ''}</td> : null}
              <td data-label="Cost">{choice.cost}</td>
              <td data-label="Privacy">{choice.privacy}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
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
      <p className="back">
        <Link href={SETTINGS_PATH}>Back to Settings</Link>
      </p>
      <h1 id="screen-title">{VOICES_TITLE}</h1>
      <p>
        What each choice changes: the sound, the speed, the cost and who hears the call. Each company bills your own
        key. Only a model and a voice that run on your machine keep the words there.
      </p>
      <OnThisPage
        parts={[
          ['piece-runner', 'Who runs the call'] as const,
          ['piece-answers', WHO_ANSWERS_TITLE] as const,
          ...PIECES.map((piece) => [`piece-${piece.capability}`, piece.title] as const),
          ['piece-where', 'Where it lives'] as const,
        ]}
      />
      <WhoRuns />
      <WhoAnswers slug={slug} />
      <ThinkingPart slug={slug} />
      {PIECES.map((piece) => {
        const current = inUse(piece.capability);
        return (
          <section key={piece.capability} className="card" aria-labelledby={`piece-${piece.capability}`}>
            <h2 id={`piece-${piece.capability}`}>{piece.title}</h2>
            <p>{piece.about}</p>
            {chosen && current === null ? <p className="muted">None is chosen.</p> : null}
            <Choices piece={piece} current={current} />
            {piece.capability === 'llm' && current === 'llm.openai-compatible' ? <TimeModel slug={slug} /> : null}
            <Link href={reconfigurePath(piece.capability)} className="btn btn-secondary">
              {current === null ? 'Choose one' : 'Switch'}
              <span className="sr-only">: {piece.title}</span>
            </Link>
          </section>
        );
      })}
      <section className="card" aria-labelledby="piece-where">
        <h2 id="piece-where">Where it lives</h2>
        <p>Cardea and everything it remembers can stay on this machine or move to a server of your own.</p>
        <Link href={WHERE_PATH} className="btn btn-secondary">
          Choose where it runs
        </Link>
      </section>
      <section className="card" aria-label="Hear a voice before switching">
        <details>
          <summary>
            Hear every voice<span className="small muted"> Play each one saying your first words</span>
          </summary>
          <CharacterVoices slug={slug} />
        </details>
      </section>
    </section>
  );
}
