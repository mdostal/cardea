// Background sound (PANT-4293): the quiet room behind the voice. Each one is heard as a caller hears it, under the
// receptionist's own voice in phone quality, before it is chosen. It is a setting of the receptionist, so it holds
// for whoever answers. Hearing one never uses the voice service without saying so first.
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { OperationError } from '../api/client';
import type { OperationInput, OperationOutput } from '../api/operations';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { ConfirmButton } from '../components/ConfirmButton';
import { Loading } from '../components/Loading';
import { StatusLine } from '../components/StatusLine';
import { Fold, useUnsaved } from './Fold';
import { AddOwnSound } from './OwnSounds';
import { PlayButton } from './PlayButton';
import { useRoomPreview } from './room-preview';
import type { Sampler } from './sampler';

type Shown = OperationOutput<'room_sound.show'>;
type Kind = OperationInput<'room_sound.preview'>['sound'];

const SOUNDS: readonly { kind: Kind; title: string; about: string }[] = [
  { kind: 'fan', title: 'Soft fan', about: 'The air of a room and a fan turning in it.' },
  { kind: 'home', title: 'Soft home', about: 'A quiet house, now and then a dull sound in another room.' },
  { kind: 'office', title: 'Soft office', about: 'A few people far off, hands on keyboards.' },
  { kind: 'coffee_shop', title: 'Soft coffee shop', about: 'The murmur of many people, a cup now and then.' },
];
const LEVEL = { min: -60, max: -36, usual: -46 } as const;

/** What a level is like, for whoever does not think in decibels. */
export function levelWords(level: number): string {
  if (level <= -54) return 'barely there';
  if (level <= -49) return 'very soft';
  if (level <= -43) return 'soft';
  if (level <= -39) return 'easy to notice';
  return 'loud: only for a busy sales floor';
}

/** The choice as the page holds it: a kind, or `own/<file>` for one sound of one's own. */
const chosenIn = (shown: Shown): string =>
  shown.choice === 'own' && shown.own !== 'any' ? `own/${shown.own}` : shown.choice;

const titleOf = (file: string): string => {
  const words = file.replace(/\.wav$/, '').replace(/[-_]+/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};

export function SoundPart({
  slug,
  name,
  voice,
  sampler,
}: {
  slug: string;
  /** The assistant's name as the page has it now. */
  name: string;
  /** The voice chosen on the page; absent, the stored one. */
  voice?: NonNullable<OperationInput<'room_sound.preview'>['voice']> | undefined;
  sampler: Pick<Sampler, 'state' | 'stop'>;
}) {
  const { client } = useServices();
  const base = useId();
  const [shown, setShown] = useState<Shown>();
  const [choice, setChoice] = useState('none');
  const [level, setLevel] = useState<number>(LEVEL.usual);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const preview = useRoomPreview();

  const load = useCallback(
    async (keep = false) => {
      try {
        const result = await client.call('room_sound.show', { slug });
        if (result.kind !== 'done') return;
        setShown(result.data);
        if (keep) return;
        setChoice(chosenIn(result.data));
        setLevel(result.data.level_dbfs);
      } catch (error) {
        setProblem(error instanceof OperationError ? error.message : 'Could not read its background sound. Try again.');
      }
    },
    [client, slug],
  );
  useEffect(() => void load(), [load]);

  // One sound at a time on the page: a voice that starts elsewhere ends this one.
  const { stop } = preview;
  const elsewhere = sampler.state !== 'idle';
  useEffect(() => {
    if (elsewhere) stop();
  }, [elsewhere, stop]);

  // Moving the slider while it plays plays it again as loud as it now stands.
  const relevel = useRef(preview.relevel);
  relevel.current = preview.relevel;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const timer = setTimeout(() => relevel.current(level), 300);
    return () => clearTimeout(timer);
  }, [level]);

  // The question about the voice service takes the focus, on the answer that costs nothing.
  const asked = preview.state === 'needed';
  const free = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (asked) free.current?.focus();
  }, [asked]);

  const mine = shown?.clips.filter((clip) => clip.source === 'operator') ?? [];
  const own = mine.filter((clip) => clip.kind === 'own');
  const instead = mine.filter((clip) => clip.kind !== 'own');
  /** It is set to a sound of one's own that is not here any more. */
  const gone =
    shown?.choice === 'own' && (shown.own === 'any' ? own.length === 0 : !own.some((clip) => clip.name === shown.own));
  const changed = shown !== undefined && (choice !== chosenIn(shown) || level !== shown.level_dbfs);
  useUnsaved('sound', changed);

  const titled = (kind: string): string =>
    kind === 'none'
      ? 'none'
      : kind === 'random'
        ? 'a different one each call'
        : kind === 'own'
          ? 'any of yours'
          : (SOUNDS.find((one) => one.kind === kind)?.title.toLowerCase() ?? kind);
  const nowWords = (now: Shown): string =>
    now.choice === 'own' && now.own !== 'any' ? titleOf(now.own) : titled(now.choice);
  const heardAs = new Map<string, string>([
    ...SOUNDS.map((one) => [one.kind, one.title] as const),
    ...mine.map((clip) => [`${clip.kind}/${clip.name}`, titleOf(clip.name)] as const),
  ]);
  const press = (key: string, sound: Kind, file?: string) => {
    sampler.stop();
    preview.press(
      key,
      { slug, sound, ...(file === undefined ? {} : { name: file }), ...(voice === undefined ? {} : { voice }) },
      level,
    );
  };
  const play = (key: string, sound: Kind, file?: string) => (
    <PlayButton
      id={key}
      label={heardAs.get(key) ?? 'it'}
      sampler={{ at: preview.at, state: preview.state === 'needed' ? 'idle' : preview.state }}
      onPlay={() => press(key, sound, file)}
    />
  );
  const remove = (clip: Shown['clips'][number]) => (
    <ConfirmButton
      label={`Delete ${titleOf(clip.name)}`}
      short="Delete"
      variant="quiet"
      run={async (confirm) => {
        if (preview.at === `${clip.kind}/${clip.name}`) preview.stop();
        try {
          await client.call('room_sound.remove', { name: clip.name, kind: clip.kind as Kind }, { confirm });
        } catch (error) {
          if (!(error instanceof OperationError) || error.code !== 'confirm_declined')
            setProblem(error instanceof OperationError ? error.message : 'Could not delete it.');
        }
        await load(true);
      }}
    />
  );
  const change = (update: () => void) => {
    setSaved(false);
    update();
  };

  const save = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const [kind, file] = choice.split('/');
      const result = await client.call('room_sound.set', {
        slug,
        choice: kind as NonNullable<OperationInput<'room_sound.set'>['choice']>,
        level,
        ...(kind === 'own' ? { own: file ?? 'any' } : {}),
      });
      if (result.kind !== 'done') return;
      await load();
      setSaved(true);
    } catch (error) {
      setProblem(error instanceof OperationError ? error.message : 'Could not save it. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const now = preview.at === null ? '' : (heardAs.get(preview.at) ?? 'The sound');
  const radio = (value: string, title: string, about: string) => (
    <label className="choice">
      <input
        type="radio"
        name={`${base}-sound`}
        checked={choice === value}
        onChange={() => change(() => setChoice(value))}
      />
      <span>
        {title}
        <span className="small muted">{about}</span>
      </span>
    </label>
  );

  return (
    <Fold part="sound" title="Background sound" now={shown ? nowWords(shown) : undefined}>
      <section className="custom-part" aria-labelledby="sound-title">
        <header>
          <h2 id="sound-title">Background sound</h2>
          <p className="muted">
            A quiet room behind its voice, so the line is not dead between sentences. Play one to hear what a caller
            hears: {name}'s voice over it, in phone quality.
          </p>
        </header>
        {shown ? (
          <>
            {gone ? (
              <StatusLine tone="warn">
                It is set to a sound of your own that is not here any more. Callers hear the soft fan until you choose
                another.
              </StatusLine>
            ) : null}
            <fieldset>
              <legend className="sr-only">Background sound</legend>
              <div className="sound-row">{radio('none', 'None', 'Silence between sentences.')}</div>
              {SOUNDS.map(({ kind, title, about }) => {
                const played = instead.filter((clip) => clip.kind === kind);
                return (
                  <div className="sound-row" key={kind}>
                    {radio(
                      kind,
                      title,
                      played.length > 0
                        ? `Plays yours in its place: ${played.map((clip) => titleOf(clip.name)).join(', ')}.`
                        : about,
                    )}
                    {play(kind, kind)}
                  </div>
                );
              })}
              {own.map((clip) => (
                <div className="sound-row" key={clip.name}>
                  {radio(`own/${clip.name}`, titleOf(clip.name), 'Your own.')}
                  {play(`own/${clip.name}`, 'own', clip.name)}
                  {remove(clip)}
                </div>
              ))}
              {own.length > 1 || choice === 'own' ? (
                <div className="sound-row">
                  {radio('own', 'Any of yours', 'A different one each call, also of those you add later.')}
                </div>
              ) : null}
              <div className="sound-row">
                {radio('random', 'A different one each call', 'One of the soft sounds, picked for each call.')}
              </div>
            </fieldset>
            <div className="sound-field sound-level">
              <label htmlFor={`${base}-level`}>How loud it is</label>
              <input
                id={`${base}-level`}
                type="range"
                min={LEVEL.min}
                max={LEVEL.max}
                step={1}
                value={level}
                aria-valuetext={`${levelWords(level)}, ${level} decibels`}
                onChange={(event) => change(() => setLevel(Number(event.target.value)))}
              />
              <span className="small muted" aria-hidden="true">
                {levelWords(level)} ({level} dB)
              </span>
              {level === LEVEL.usual ? null : (
                <Button variant="quiet" onClick={() => change(() => setLevel(LEVEL.usual))}>
                  Back to the usual level
                </Button>
              )}
            </div>
            <p role="status" className="sound-state" data-state={preview.state}>
              {preview.state === 'playing'
                ? preview.spoken
                  ? `Playing: ${now}, with the voice. Press it again to stop.`
                  : `Playing: ${now}, by itself. Press it again to stop.`
                : preview.state === 'making'
                  ? `Getting ${now} ready...`
                  : preview.state === 'needed'
                    ? 'There is no sample of this voice yet. Making one uses your voice service once, for one short line. After that, listening is free.'
                    : 'Nothing is playing.'}
            </p>
            {asked ? (
              <div className="row">
                <Button ref={free} variant="secondary" onClick={() => preview.go('alone')}>
                  Play the sound alone, free
                </Button>
                <Button onClick={() => preview.go('make')}>Make the sample and play</Button>
                <Button variant="quiet" onClick={preview.stop}>
                  Cancel
                </Button>
              </div>
            ) : null}
            {preview.problem ? <StatusLine tone="bad">{preview.problem}</StatusLine> : null}
            {changed ? (
              <div className="row">
                <Button disabled={busy} onClick={() => void save()}>
                  {busy ? 'Saving...' : 'Use this sound'}
                </Button>
              </div>
            ) : saved ? (
              <StatusLine tone="ok">Saved. The next call has it.</StatusLine>
            ) : null}
            {instead.length > 0 ? (
              <ul className="own-sounds" aria-label="Your sounds in place of others">
                {instead.map((clip) => {
                  const key = `${clip.kind}/${clip.name}`;
                  return (
                    <li key={key}>
                      <span>
                        {titleOf(clip.name)}
                        <span className="small muted"> in place of {titled(clip.kind)}</span>
                      </span>
                      {play(key, clip.kind as Kind, clip.name)}
                      {remove(clip)}
                    </li>
                  );
                })}
              </ul>
            ) : null}
            <AddOwnSound taken={own.map((clip) => titleOf(clip.name).toLowerCase())} onAdded={() => void load(true)} />
            <p className="small muted">
              It is heard on Plivo phone lines and in Google Meet. A Twilio line and the talk on this page do not have
              it. It stops when a person takes the call.
            </p>
          </>
        ) : problem ? null : (
          <Loading what="its background sound" />
        )}
        {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      </section>
    </Fold>
  );
}
