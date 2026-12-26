// Hear a voice before choosing it (PANT-2918): the voices a speech provider documents, each with a play
// button that has the voice say the receptionist's opening line (or a line the operator types). The
// list comes from `character.voices`, never from the UI. A new sample spends the operator's own speech
// credits; a repeat plays from the cache. Choosing a voice stays in the character or the tts settings.
// On the Characters screen (PANT-3379) an assistant's own voice (PANT-3338) is played the same way, and
// a typed line longer than the cap is refused here, before any call. Where the provider lists an
// account's own voices (PANT-3533), their names and descriptions are the provider's text, shown as marked
// data only; a voice id that is not in the list can be typed and played.
import { useEffect, useState } from 'react';
import {
  type OperationOutput,
  type Untrusted,
  type UntrustedText as UntrustedValue,
  untrustedAt,
} from '../api/operations';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { UntrustedText } from '../components/UntrustedText';

type Voices = OperationOutput<'character.voices'>;

/** The longest line a sample says; the server refuses a longer one, and so does this screen first. */
export const MAX_LINE = 300;
const AUDIO = /^data:audio\/(?:mpeg|wav);base64,[A-Za-z0-9+/=]+$/;

interface Played {
  voice: string;
  audio: string;
  cached: boolean;
  text?: UntrustedValue;
}

/** An assistant's own voice (PANT-3338), played in place of the character's. */
export interface OwnVoice {
  assistant: string;
  voice: string;
  provider: string | null;
}

export function CharacterVoices({ slug, own = [] }: { slug: string; own?: readonly OwnVoice[] }) {
  const { client } = useServices();
  const [provider, setProvider] = useState<string>();
  const [list, setList] = useState<Voices>();
  const [outside, setOutside] = useState<Untrusted>({});
  const [typed, setTyped] = useState('');
  const [problem, setProblem] = useState<string>();
  const [line, setLine] = useState('');
  const [busy, setBusy] = useState<string>();
  const [played, setPlayed] = useState<Played>();

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    client
      .call('character.voices', provider ? { slug, provider } : { slug }, { signal })
      .then((result) => {
        if (result.kind === 'done' && !signal.aborted) {
          setList(result.data);
          setOutside(result.untrusted);
        }
      })
      .catch(() => {
        if (!signal.aborted) setProblem('Could not load the voices.');
      });
    return () => controller.abort();
  }, [client, slug, provider]);

  async function play(voice: string, provider = list?.provider) {
    if (!list) return;
    const text = line.trim();
    if (text.length > MAX_LINE) {
      setProblem(
        `The line is ${text.length} characters; a sample says at most ${MAX_LINE}. Shorten it and play again.`,
      );
      return;
    }
    setBusy(voice);
    setProblem(undefined);
    try {
      const result = await client.call('character.sample', {
        slug,
        voice,
        ...(provider ? { provider } : {}),
        audio: true,
        ...(text ? { text } : {}),
      });
      if (result.kind !== 'done' || !result.data.audio || !AUDIO.test(result.data.audio)) {
        setProblem('The sample did not come back as audio.');
        return;
      }
      setPlayed({ voice, audio: result.data.audio, cached: result.data.cached, text: result.untrusted.text });
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Could not make the sample.');
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <section className="stack" aria-label="Voices">
      <h2>Voices</h2>
      <p className="muted">
        Hear a voice say the opening line before choosing it. A new sample uses your own speech key and credits; playing
        it again comes from the cache. To choose a voice, set it in the character or run{' '}
        <code>cardea settings wizard {slug} tts</code>.
      </p>
      {list && list.providers.length > 1 && (
        <select
          className="field"
          aria-label="Speech provider"
          value={list.provider}
          onChange={(event) => setProvider(event.target.value)}
        >
          {list.providers.map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
        </select>
      )}
      <input
        className="field"
        aria-label="Line to say"
        placeholder="The opening line"
        value={line}
        onChange={(event) => setLine(event.target.value)}
      />
      {problem && <p role="alert">{problem}</p>}
      {played && (
        <div className="stack">
          <span className="muted">
            {played.voice}
            {played.cached ? ' (from the cache)' : ''}
          </span>
          {/* biome-ignore lint/a11y/useMediaCaption: a voice sample of one spoken line; the line is shown below. */}
          <audio controls autoPlay src={played.audio} aria-label={`Sample of ${played.voice}`} />
          {played.text && (
            <UntrustedText text={played.text.text} source={played.text.source} truncated={played.text.truncated} />
          )}
        </div>
      )}
      {list && own.length > 0 && (
        <ul className="voice-list" aria-label="Assistants' own voices">
          {own.map((entry) => (
            <li className="voice-row" key={entry.assistant}>
              <span>
                <strong>{entry.voice}</strong>
                <span className="muted"> · {entry.assistant}'s own voice</span>
              </span>
              <Button
                variant="secondary"
                aria-label={`Play ${entry.assistant}'s own voice`}
                disabled={busy !== undefined}
                onClick={() => play(entry.voice, entry.provider ?? list.provider)}
              >
                {busy === entry.voice ? 'Making…' : 'Play'}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {!list && !problem && <p role="status">Loading voices…</p>}
      {list?.account && <p className="muted">{list.account} These are the voices it documents.</p>}
      {list && list.voices.length === 0 && <p className="muted">{list.provider} has no list of voices here.</p>}
      {list && (
        <form
          className="voice-row"
          onSubmit={(event) => {
            event.preventDefault();
            if (typed.trim() !== '') void play(typed.trim());
          }}
        >
          <input
            className="field"
            aria-label="Voice id"
            placeholder="A voice id that is not in the list"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
          <Button variant="secondary" type="submit" disabled={busy !== undefined || typed.trim() === ''}>
            Play
          </Button>
        </form>
      )}
      {list && list.voices.length > 0 && (
        <ul className="voice-list">
          {list.voices.map((voice, index) => (
            <li className="voice-row" key={voice.name}>
              <span>
                <strong>{voice.name}</strong>
                {voice.note ? <span className="muted"> · {voice.note}</span> : null}
                <ProviderText at={untrustedAt(outside, `voices[${index}].label`)} />
                <ProviderText at={untrustedAt(outside, `voices[${index}].description`)} />
                <ProviderText at={untrustedAt(outside, `voices[${index}].language`)} />
                {voice.current ? <span className="muted"> · current</span> : null}
              </span>
              <Button
                variant="secondary"
                aria-label={`Play ${voice.name}`}
                disabled={busy !== undefined}
                onClick={() => play(voice.name)}
              >
                {busy === voice.name ? 'Making…' : 'Play'}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** One field of what the provider says about a voice: outside text, shown as marked data. */
function ProviderText({ at }: { at: UntrustedValue | undefined }) {
  if (at === undefined) return null;
  return (
    <span className="muted">
      {' · '}
      <UntrustedText text={at.text} source={at.source} truncated={at.truncated} />
    </span>
  );
}
