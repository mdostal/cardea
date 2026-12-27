// Persona (PANT-3532): start from one of the starter personas or from nothing; every word stays free text. The
// starters come from `assistants.starters`; they are words only and sit below the role's fixed rules.
import { useEffect, useId, useState } from 'react';
import { type OperationOutput, type Untrusted, untrustedAt } from '../api/operations';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { Loading } from '../components/Loading';
import { CAPS, type Draft } from './draft';
import { Fold } from './Fold';
import { PlayButton } from './PlayButton';
import type { Sampler } from './sampler';
import type { Voice } from './VoicePart';

/** How many are shown before "Show all". */
const FIRST = 3;

export interface Starter {
  id: string;
  title: string;
  name: string;
  suits: string;
  tone: string;
  bio: string;
  line: string;
  style: string;
  words: string[];
}

function startersOf(data: OperationOutput<'assistants.starters'>, untrusted: Untrusted): Starter[] {
  return data.starters.map((one, i) => {
    const at = (field: 'title' | 'name' | 'suits' | 'tone' | 'bio' | 'line' | 'speaking_style') =>
      untrustedAt(untrusted, `starters[${i}].${field}`)?.text ?? one[field] ?? '';
    return {
      id: one.id,
      title: at('title') || one.id,
      name: at('name'),
      suits: at('suits'),
      tone: at('tone'),
      bio: at('bio'),
      line: at('line'),
      style: at('speaking_style'),
      words: one.voice_words,
    };
  });
}

export function useStarters(): Starter[] | undefined {
  const { client } = useServices();
  const [starters, setStarters] = useState<Starter[]>();
  useEffect(() => {
    const controller = new AbortController();
    client.call('assistants.starters', {}, { signal: controller.signal }).then(
      (result) => {
        if (result.kind === 'done' && !controller.signal.aborted)
          setStarters(startersOf(result.data, result.untrusted));
      },
      () => !controller.signal.aborted && setStarters([]),
    );
    return () => controller.abort();
  }, [client]);
  return starters;
}

export function PersonaPart({
  draft,
  change,
  starters,
  picked,
  onPick,
  fitting,
  onFitting,
  canPlay,
  hear,
  sampler,
}: {
  draft: Draft;
  change(next: Partial<Draft>): void;
  starters: Starter[] | undefined;
  /** The starter the words came from, while they are unchanged. */
  picked: Starter | undefined;
  onPick(starter: Starter | null): void;
  /** A voice whose description fits the picked starter, when another one is chosen. */
  fitting: Voice | undefined;
  onFitting(voice: Voice): void;
  canPlay: boolean;
  hear(starter: Starter): void;
  sampler: Sampler;
}) {
  const base = useId();
  const [all, setAll] = useState(false);
  const short = !all && starters !== undefined && starters.length > FIRST + 1;
  // The chosen one is always among them.
  const others = starters?.filter((one) => one.id !== picked?.id).slice(0, FIRST - (picked ? 1 : 0));
  const shown = short ? starters.filter((one) => one.id === picked?.id || others?.includes(one)) : starters;
  const blank = !draft.tone.trim() && !draft.bio.trim();
  return (
    <Fold part="persona" title="Persona" now={picked?.title ?? (blank ? 'none yet' : 'your own words')}>
      <section className="custom-part" aria-labelledby="persona-title">
        <header>
          <h2 id="persona-title">Persona</h2>
          <p className="muted">
            How it comes across. Start from one of these and change any word, or write your own. What it may do stays
            the same.
          </p>
        </header>
        {!starters ? <Loading what="personas" /> : null}
        <ul className="custom-personas">
          {shown?.map((one) => (
            <li
              key={one.id}
              data-chosen={picked?.id === one.id ? 'yes' : undefined}
              data-playing={sampler.at === `persona:${one.id}` && sampler.state === 'playing' ? 'yes' : undefined}
            >
              <div className="custom-persona-head">
                <h3>{one.title}</h3>
                {canPlay ? (
                  <PlayButton id={`persona:${one.id}`} label={one.title} sampler={sampler} onPlay={() => hear(one)} />
                ) : null}
              </div>
              <blockquote>{one.line}</blockquote>
              <p className="small muted">{one.suits}</p>
              <Button
                variant={picked?.id === one.id ? 'primary' : 'secondary'}
                aria-pressed={picked?.id === one.id}
                aria-label={`Use ${one.title}`}
                onClick={() => onPick(one)}
              >
                {picked?.id === one.id ? 'Chosen' : 'Use this'}
              </Button>
            </li>
          ))}
          {starters ? (
            <li className="custom-own" data-chosen={blank ? 'yes' : undefined}>
              <h3>Your own</h3>
              <p>Start with an empty page and write it in your words.</p>
              <Button variant={blank ? 'primary' : 'secondary'} aria-pressed={blank} onClick={() => onPick(null)}>
                Write your own
              </Button>
            </li>
          ) : null}
        </ul>
        {short ? (
          <Button variant="secondary" className="custom-all" onClick={() => setAll(true)}>
            Show all {starters.length} personas
          </Button>
        ) : null}
        {picked ? (
          <div className="custom-suggest" role="status">
            {picked.name && picked.name !== draft.name.trim() ? (
              <Button variant="secondary" onClick={() => change({ name: picked.name })}>
                Call it {picked.name}
              </Button>
            ) : null}
            {fitting ? (
              <Button variant="secondary" onClick={() => onFitting(fitting)}>
                Use a voice that fits: {fitting.name}
                {fitting.note ? ` (${fitting.note})` : ''}
              </Button>
            ) : null}
          </div>
        ) : null}
        <div className="custom-words-form">
          <label className="custom-field">
            Name callers hear
            <input
              id={`${base}-name`}
              className="field"
              maxLength={CAPS.name}
              autoComplete="off"
              value={draft.name}
              onChange={(event) => change({ name: event.target.value })}
            />
          </label>
          <label className="custom-field">
            How it sounds
            <textarea
              id={`${base}-tone`}
              className="field"
              rows={2}
              maxLength={CAPS.tone}
              placeholder="For example: warm, brief and a little playful"
              value={draft.tone}
              onChange={(event) => change({ tone: event.target.value })}
            />
          </label>
          <label className="custom-field">
            How it behaves
            <textarea
              id={`${base}-bio`}
              className="field"
              rows={4}
              maxLength={CAPS.bio}
              placeholder="For example: uses the caller's name once, and says what happens next"
              value={draft.bio}
              onChange={(event) => change({ bio: event.target.value })}
            />
          </label>
          <p className="small muted">
            {draft.tone.length} of {CAPS.tone} and {draft.bio.length} of {CAPS.bio} letters used.
          </p>
        </div>
      </section>
    </Fold>
  );
}
