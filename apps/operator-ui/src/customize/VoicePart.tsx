// Voice (PANT-3532): the provider, then the voice, each heard with one press before it is chosen. Providers and
// voices come from the speech adapters of this build (`voices.providers`, `character.voices`); this page keeps no
// list of either. A provider without its key says what it needs and takes the key here.
import { useEffect, useId, useMemo, useState } from 'react';
import { type OperationOutput, type Untrusted, untrustedAt, type VoiceProvider } from '../api/operations';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { Loading } from '../components/Loading';
import { StatusLine } from '../components/StatusLine';
import { AdapterKeyForm } from '../setup/AdapterKeyForm';
import { CAPS, costLine, type Draft, filterWords, matches, wordsOf } from './draft';
import { Fold } from './Fold';
import { PlayButton } from './PlayButton';
import type { Sampler } from './sampler';

/** One voice on offer: its id as the provider takes it, what a person calls it, and how the provider describes it. */
export interface Voice {
  name: string;
  label: string;
  note: string | null;
}

/**
 * The voices of an answer. What a provider says about an account's own voices is outside text, so it comes in the
 * marked part (PANT-3533) and is only ever shown as text; a build without account lists leaves those out.
 */
export function voicesIn(data: OperationOutput<'character.voices'>, untrusted: Untrusted): Voice[] {
  return data.voices.map((voice, i) => {
    const said = (field: string) => untrustedAt(untrusted, `voices[${i}].${field}`)?.text.trim() || undefined;
    const tags = said('tags')
      ?.replace(/["[\]]/g, '')
      .replace(/,\s*/g, ', ');
    const words = [said('description'), tags, said('language')].filter(Boolean).join('. ');
    return { name: voice.name, label: said('label') ?? voice.name, note: voice.note ?? (words || null) };
  });
}

/** What `character.sample` and `assistants.set` take for a voice. */
const VOICE_ID = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/;

/** How many voices of a long list are there at first. */
const FIRST = 12;

/** The voices each provider lists, read once per provider. */
export function useVoices(slug: string, provider: string | undefined) {
  const { client } = useServices();
  const [lists, setLists] = useState<Record<string, Voice[]>>({});
  const [failed, setFailed] = useState<string>();
  const have = provider !== undefined && lists[provider] !== undefined;
  useEffect(() => {
    if (provider === undefined || have) return;
    const controller = new AbortController();
    setFailed(undefined);
    client.call('character.voices', { slug, provider }, { signal: controller.signal }).then(
      (result) => {
        if (result.kind === 'done' && !controller.signal.aborted)
          setLists((now) => ({ ...now, [provider]: voicesIn(result.data, result.untrusted) }));
      },
      () => !controller.signal.aborted && setFailed(provider),
    );
    return () => controller.abort();
  }, [client, slug, provider, have]);
  return {
    voices: provider === undefined ? undefined : lists[provider],
    failed: failed === provider && failed !== undefined,
  };
}

export function VoicePart({
  slug,
  draft,
  change,
  providers,
  provider,
  onProvider,
  onKey,
  voices,
  failed,
  line,
  onLine,
  sampler,
  now,
}: {
  slug: string;
  draft: Draft;
  change(next: Partial<Draft>): void;
  providers: VoiceProvider[] | undefined;
  provider: VoiceProvider | undefined;
  onProvider(id: string): void;
  onKey(): void;
  voices: Voice[] | undefined;
  failed: boolean;
  line: string;
  onLine(line: string): void;
  sampler: Sampler;
  /** What a person calls the chosen voice. */
  now: string;
}) {
  const [search, setSearch] = useState('');
  const [typed, setTyped] = useState('');
  const [all, setAll] = useState(false);
  const base = useId();
  const words = useMemo(() => filterWords(voices ?? []), [voices]);
  const wanted = search.trim().toLowerCase();
  // What is chosen counts for this provider only when the draft is with it.
  const here = provider !== undefined && draft.provider === provider.id;
  const chosen = here ? draft.voice : '';
  const found = (voices ?? []).filter((voice) => matches(voice, wanted));
  // A long list starts short; a search, or asking for it, shows the rest. The chosen voice is always there.
  const short = !all && !wanted && found.length > FIRST + 3;
  const shown = short ? found.filter((voice, i) => i < FIRST || voice.name === chosen) : found;
  const unlisted = chosen !== '' && voices !== undefined && !voices.some((voice) => voice.name === chosen);
  const cost = provider ? costLine(provider, line) : undefined;

  const pick = (voice: string) => {
    if (!provider) return;
    // A model or a style of another provider means nothing to this one.
    change({
      provider: provider.id,
      voice,
      ...(here ? {} : { model: '' }),
      ...(provider.takes_style ? {} : { style: '' }),
    });
  };
  const hear = (voice: string) => {
    if (!provider) return;
    sampler.play(`voice:${provider.id}:${voice}`, {
      slug,
      provider: provider.id,
      voice,
      ...(here && draft.model ? { model: draft.model } : {}),
      ...(provider.takes_style ? { instructions: draft.style.trim() } : {}),
      text: line,
    });
  };
  const id = typed.trim();

  return (
    <Fold part="voice" title="Voice" now={now}>
      <section className="custom-part" aria-labelledby="voice-title">
        <header>
          <h2 id="voice-title">Voice</h2>
          <p className="muted">Press play to hear one. Pick it and it answers in that voice.</p>
        </header>
        {!providers ? (
          <Loading what="voices" />
        ) : providers.length === 0 ? (
          <StatusLine tone="info">This Cardea has no speech provider yet.</StatusLine>
        ) : (
          <fieldset className="custom-providers">
            <legend className="sr-only">Speech provider</legend>
            {providers.map((one) => (
              <label key={one.id} className="custom-provider">
                <input
                  type="radio"
                  name={`${base}-provider`}
                  checked={provider?.id === one.id}
                  onChange={() => {
                    setSearch('');
                    onProvider(one.id);
                  }}
                />
                <span>
                  <strong>{one.title}</strong>
                  <span className="small muted">{one.ready ? 'Ready' : 'Needs a key'}</span>
                </span>
              </label>
            ))}
          </fieldset>
        )}
        {provider && !provider.ready ? (
          <div className="custom-key">
            <p>
              <strong>{provider.title}</strong> needs {provider.needs.length === 1 ? 'one thing' : 'this'} first:{' '}
              {provider.needs.join(', ')}.
            </p>
            <AdapterKeyForm
              key={provider.id}
              receptionist={slug}
              adapter={provider.id}
              command={`cardea settings wizard ${slug} tts`}
              onStored={onKey}
            />
          </div>
        ) : null}
        {provider && failed ? (
          <StatusLine tone="bad">The voices could not be read. Try again in a moment.</StatusLine>
        ) : null}
        {provider && !voices && !failed ? <Loading what="voices" /> : null}
        {provider && voices && voices.length > 0 ? (
          <>
            <div className="custom-filter">
              <label htmlFor={`${base}-search`}>Find a voice</label>
              <input
                id={`${base}-search`}
                className="field"
                type="search"
                placeholder="a name, or a word like warm"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              {words.length > 0 ? (
                <fieldset className="custom-words">
                  <legend className="sr-only">Show voices described as</legend>
                  {words.map((word) => (
                    <button
                      key={word}
                      type="button"
                      className="chip"
                      aria-pressed={wanted === word}
                      onClick={() => setSearch(wanted === word ? '' : word)}
                    >
                      {word}
                    </button>
                  ))}
                </fieldset>
              ) : null}
            </div>
            <p className="sr-only" role="status">
              {found.length} of {voices.length} voices
            </p>
            {shown.length === 0 ? (
              <p>
                {provider.title} describes no voice as "{search.trim()}".{' '}
                <Button variant="quiet" onClick={() => setSearch('')}>
                  Show all {voices.length}
                </Button>
              </p>
            ) : null}
            <ul className="custom-voices" aria-label={`Voices of ${provider.title}`}>
              {shown.map((voice) => (
                <li key={voice.name} data-chosen={chosen === voice.name ? 'yes' : undefined}>
                  <PlayButton
                    id={`voice:${provider.id}:${voice.name}`}
                    label={voice.label}
                    sampler={sampler}
                    onPlay={() => hear(voice.name)}
                  />
                  <label>
                    <input
                      type="radio"
                      name={`${base}-voice`}
                      checked={chosen === voice.name}
                      onChange={() => pick(voice.name)}
                    />
                    <span>
                      <strong>{voice.label}</strong>
                      {voice.note ? (
                        <span className="small muted">{wordsOf(voice.note).length > 0 ? voice.note : ''}</span>
                      ) : null}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            {short ? (
              <Button variant="secondary" className="custom-all" onClick={() => setAll(true)}>
                Show all {found.length} voices
              </Button>
            ) : null}
          </>
        ) : null}
        {sampler.problem ? <StatusLine tone="bad">{sampler.problem}</StatusLine> : null}
        {cost ? <p className="small muted">{cost}</p> : null}
        {provider ? (
          <details className="custom-more">
            <summary>More: another voice, the model, how it speaks</summary>
            <div className="stack">
              <form
                className="custom-id"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (VOICE_ID.test(id)) pick(id);
                }}
              >
                <label htmlFor={`${base}-id`}>A voice that is not in the list</label>
                <p className="small muted" id={`${base}-id-about`}>
                  Paste its name or id from {provider.title}, for example a voice you made there.
                </p>
                <div className="row">
                  <input
                    id={`${base}-id`}
                    className="field"
                    maxLength={64}
                    autoComplete="off"
                    spellCheck={false}
                    aria-describedby={`${base}-id-about`}
                    value={typed}
                    onChange={(event) => setTyped(event.target.value)}
                  />
                  {VOICE_ID.test(id) ? (
                    <PlayButton
                      id={`voice:${provider.id}:${id}`}
                      label={id}
                      sampler={sampler}
                      onPlay={() => hear(id)}
                    />
                  ) : null}
                  <Button type="submit" variant="secondary" disabled={!VOICE_ID.test(id)}>
                    Use it
                  </Button>
                </div>
                {unlisted ? (
                  <p className="small" role="status">
                    Chosen: <strong>{chosen}</strong>
                  </p>
                ) : null}
              </form>
              {provider.models.length > 0 ? (
                <label className="custom-field">
                  Speech model
                  <select
                    className="field"
                    value={here ? draft.model : ''}
                    disabled={!here}
                    onChange={(event) => change({ model: event.target.value })}
                  >
                    <option value="">The usual one ({provider.models[0]})</option>
                    {[...new Set([...provider.models, ...(here && draft.model ? [draft.model] : [])])].map((model) => (
                      <option key={model} value={model}>
                        {model}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              {provider.takes_style ? (
                <label className="custom-field">
                  How it speaks
                  <textarea
                    className="field"
                    rows={2}
                    maxLength={CAPS.style}
                    placeholder="For example: slowly and warmly, with a smile"
                    value={draft.style}
                    onChange={(event) => change({ style: event.target.value })}
                  />
                </label>
              ) : null}
              <label className="custom-field">
                What it says when you press play
                <textarea
                  className="field"
                  rows={2}
                  maxLength={CAPS.line}
                  value={line}
                  onChange={(event) => onLine(event.target.value)}
                />
              </label>
            </div>
          </details>
        ) : null}
        {draft.voice ? (
          <Button variant="quiet" onClick={() => change({ provider: '', model: '', voice: '', style: '' })}>
            Use the usual voice instead
          </Button>
        ) : null}
      </section>
    </Fold>
  );
}
