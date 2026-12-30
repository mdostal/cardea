// Customize (PANT-3532): one page for one assistant's voice, persona and character, with a talk and a typed test
// beside them that use what is chosen here before it is saved. Saving is one approval for the whole page, decided
// here by the signed-in person (D110); `assistants.set` replaces the assistant, so every stored field is sent.
//
// Names, manner and what a provider or a starter says of itself are other people's text: drawn as text only.
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { OperationError } from '../api/client';
import type { RolePairing, VoiceProvider } from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { useNameOf } from '../app/receptionists';
import { useSelection, useServices } from '../app/services';
import { AtATerminal } from '../components/AtATerminal';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { Loading } from '../components/Loading';
import { StatusLine } from '../components/StatusLine';
import { CharacterPart, Initial, Portrait, useLibrary } from '../customize/CharacterPart';
import {
  changedParts,
  type Draft,
  draftOf,
  fittingVoice,
  providerOf,
  slugOf,
  storedOf,
  triedOf,
} from '../customize/draft';
import { FirstWordsPart } from '../customize/FirstWordsPart';
import { FoldsProvider, useFolds } from '../customize/Fold';
import { GreetingsPart } from '../customize/GreetingsPart';
import { PersonaPart, type Starter, useStarters } from '../customize/PersonaPart';
import { PlayButton } from '../customize/PlayButton';
import { type CustomizePart, customizePath } from '../customize/paths';
import { SoundPart } from '../customize/SoundPart';
import { useSampler } from '../customize/sampler';
import { ThinkingFold } from '../customize/ThinkingFold';
import { useVoices, VoicePart } from '../customize/VoicePart';
import { WhoPart } from '../customize/WhoPart';
import { useThinking } from '../thinking/ThinkingPart';
import { type AssistantRow, assistantRows } from './Characters';
import { TalkWith } from './Talk';

interface Loaded {
  assistants: AssistantRow[];
  roles: RolePairing[];
}

const PARTS: readonly (readonly [CustomizePart, string])[] = [
  ['voice', 'Voice'],
  ['persona', 'Manner'],
  ['words', 'First words'],
  ['greetings', 'Greetings'],
  ['sound', 'Background sound'],
  ['character', 'Face'],
  ['thinking', 'How it thinks'],
  ['who', 'Who answers'],
];

/** What a copy that is being made has: the others belong to the job, not to the assistant. */
const COPIED: readonly CustomizePart[] = ['voice', 'persona', 'character'];

export function Customize({ assistant }: { assistant: string }) {
  const { client } = useServices();
  const { slug: selected } = useSelection();
  const query = useSearch();
  const [, go] = useLocation();
  const asked = new URLSearchParams(query).get('role') ?? undefined;
  const [loaded, setLoaded] = useState<Loaded>();
  const [problem, setProblem] = useState<string>();

  const load = useCallback(async () => {
    try {
      const [list, roles] = await Promise.all([client.call('assistants.list', {}), client.call('roles.show', {})]);
      if (list.kind !== 'done' || roles.kind !== 'done') return;
      setLoaded({ assistants: assistantRows(list.data, list.untrusted), roles: roles.data.roles });
    } catch (error) {
      setProblem(error instanceof OperationError ? error.message : 'Cardea could not be reached. Try again.');
    }
  }, [client]);
  useEffect(() => void load(), [load]);

  // A link that knew only the receptionist: go to the assistant that answers for it.
  const answering = loaded?.roles.find((one) => one.role === asked)?.default_assistant;
  const elsewhere = asked === assistant && answering !== undefined && answering !== assistant ? answering : undefined;
  useEffect(() => {
    if (elsewhere && asked) go(customizePath(elsewhere, { role: asked }) + window.location.hash, { replace: true });
  }, [elsewhere, asked, go]);

  if (problem) return <StatusLine tone="bad">{problem}</StatusLine>;
  if (!loaded || elsewhere) return <Loading what="this page" lines={6} />;
  const row = loaded.assistants.find((one) => one.slug === assistant);
  if (!row) {
    return (
      <EmptyState title="No such assistant">
        <Link href="/roles">See the assistants</Link>
      </EmptyState>
    );
  }
  // The job it is tried in: the one the link named, else one it holds, else the one selected.
  const held = row.roles.find((one) => one.default) ?? row.roles[0];
  const role =
    loaded.roles.find((one) => one.role === (asked ?? held?.role ?? selected)) ??
    loaded.roles.find((one) => one.role === selected) ??
    loaded.roles[0];
  if (!role) return <EmptyState title="No receptionist">Set one up first, then come back.</EmptyState>;
  if (!row.stored) {
    return (
      <EmptyState title="Too long to change here">
        Part of what is stored for it is too long to show here, so no page changes it yet.
        <AtATerminal command={`cardea assistants set ${assistant}`} />
      </EmptyState>
    );
  }
  return (
    <Page
      key={assistant}
      row={row}
      start={{ ...row.stored, ...(row.character ? { character: row.character } : {}) }}
      loaded={loaded}
      role={role}
      reload={load}
    />
  );
}

function Page({
  row,
  start,
  loaded,
  role,
  reload,
}: {
  row: AssistantRow;
  start: Parameters<typeof draftOf>[0];
  loaded: Loaded;
  role: RolePairing;
  reload(): Promise<void>;
}) {
  const { client } = useServices();
  const [, go] = useLocation();
  const slug = role.role;
  const stored = draftOf(start);
  const [draft, setDraft] = useState<Draft>(stored);
  /** Set while a copy is being made: it is saved as a new assistant. */
  const [copying, setCopying] = useState(false);
  const [providers, setProviders] = useState<VoiceProvider[]>();
  const [shownProvider, setShownProvider] = useState<string>();
  const [starter, setStarter] = useState<Starter>();
  const [ownLine, setOwnLine] = useState<string>();
  const [approval, setApproval] = useState<string | null>(null);
  // The question comes up where the page is not looking on a phone: go to it.
  const saving = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (approval) saving.current?.scrollIntoView?.({ block: 'start' });
  }, [approval]);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const sampler = useSampler();
  const starters = useStarters();
  const [library, reloadLibrary] = useLibrary();
  const { folds, unsaved } = useFolds();
  const { wide, setOpened } = folds;
  const thinking = useThinking(slug);
  const nameOfRole = useNameOf();

  const change = useCallback((next: Partial<Draft>) => {
    setSaved(false);
    // What waits for a yes is what was on the page when it was asked; a change starts a new question.
    setApproval(null);
    setDraft((now) => ({ ...now, ...next }));
  }, []);

  const readProviders = useCallback(async () => {
    try {
      const result = await client.call('voices.providers', { slug });
      if (result.kind === 'done') setProviders(result.data.providers);
    } catch {
      setProviders([]);
    }
  }, [client, slug]);
  useEffect(() => void readProviders(), [readProviders]);

  // The provider on show: the one opened here, else the chosen one, else one that is ready.
  const provider =
    providers?.find((one) => one.id === shownProvider) ??
    (draft.provider && providers ? providerOf(draft.provider, providers) : undefined) ??
    providers?.find((one) => one.ready && one.lists_voices) ??
    providers?.[0];
  // Stored under a short name from before: compared by its id, without counting as a change.
  const chosenId =
    providers && draft.provider ? (providerOf(draft.provider, providers)?.id ?? draft.provider) : draft.provider;
  const shown = useMemo(() => ({ ...draft, provider: chosenId }), [draft, chosenId]);
  const { voices, failed } = useVoices(slug, provider?.id);

  const name = draft.name.trim() || 'it';
  const line = ownLine ?? starter?.line ?? `Hi, this is ${name}. How can I help you today?`;
  const picked =
    starter && starter.tone === draft.tone && starter.bio === draft.bio
      ? starter
      : starters?.find((one) => one.tone === draft.tone && one.bio === draft.bio);
  const fits = picked && voices ? fittingVoice(voices, picked.words) : undefined;
  const voiceNow = shown.provider === provider?.id ? shown.voice : '';
  const voiceForLines = voiceNow || fits?.name || voices?.[0]?.name;

  const tried = useMemo(() => triedOf(shown), [shown]);
  const changed = changedParts(draft, stored);
  const dirty = copying || changed.size > 0;
  const parts = PARTS.filter(([id]) =>
    copying ? COPIED.includes(id) : id !== 'thinking' || (thinking.view !== null && thinking.view.front !== null),
  );
  // Everything on the page that is not saved, also what has a button of its own.
  const open = PARTS.filter(([id]) => changed.has(id) || unsaved.has(id));
  const newSlug = slugOf(
    draft.name,
    loaded.assistants.map((one) => one.slug),
  );

  const pickStarter = (one: Starter | null) => {
    setStarter(one ?? undefined);
    if (one === null) return change({ tone: '', bio: '', style: '' });
    change({ tone: one.tone, bio: one.bio, style: provider?.takes_style === false ? '' : one.style });
  };
  const hearStarter = (one: Starter) => {
    if (!provider) return;
    const voice = voiceNow || fittingVoice(voices ?? [], one.words)?.name || voices?.[0]?.name;
    if (!voice) return;
    sampler.play(`persona:${one.id}`, {
      slug,
      provider: provider.id,
      voice,
      ...(voiceNow && shown.model ? { model: shown.model } : {}),
      ...(provider.takes_style ? { instructions: one.style } : {}),
      text: one.line,
    });
  };

  /** Plays any line in the voice chosen on the page. */
  const hearLine =
    provider?.ready && voiceForLines
      ? {
          at: sampler.at,
          state: sampler.state,
          play: (key: string, text: string) =>
            sampler.play(key, {
              slug,
              provider: provider.id,
              voice: voiceForLines,
              ...(voiceNow && shown.model ? { model: shown.model } : {}),
              ...(provider.takes_style && shown.style.trim() ? { instructions: shown.style.trim() } : {}),
              text,
            }),
        }
      : undefined;

  const save = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const result = await client.call('assistants.set', storedOf(copying ? newSlug : row.slug, draft));
      if (result.kind === 'pending_approval') setApproval(result.approval.id);
      else await done();
    } catch (error) {
      setProblem(error instanceof OperationError ? error.message : 'Could not save it. Try again.');
    } finally {
      setBusy(false);
    }
  };
  const done = async () => {
    setApproval(null);
    setSaved(true);
    await reload();
    if (copying) go(customizePath(newSlug, { role: slug, part: 'who' }));
  };
  const copy = () => {
    setCopying(true);
    change({ name: `${draft.name.trim()} two`.slice(0, 60), meetingName: '' });
    // The copy needs a name of its own before anything else.
    setOpened('persona', true);
    requestAnimationFrame(() => document.getElementById('persona')?.scrollIntoView?.({ block: 'start' }));
  };

  // A link to one part (`#persona`) opens the page there once it is drawn.
  const ready = providers !== undefined && library !== undefined && starters !== undefined;
  useEffect(() => {
    if (!ready) return;
    const part = window.location.hash.slice(1);
    if (part) document.getElementById(part)?.scrollIntoView?.({ block: 'start' });
  }, [ready]);

  const worn = library?.find((one) => one.id === draft.character);
  const portrait = (
    <div className="custom-face">
      {worn ? <Portrait id={worn.id} name={worn.name} /> : <Initial name={draft.name} />}
    </div>
  );
  const voiceWords = shown.voice
    ? [
        voices?.find((one) => one.name === voiceNow)?.label ?? shown.voice,
        providers && providerOf(shown.provider, providers)?.title,
      ]
        .filter(Boolean)
        .join(', ')
    : 'its usual voice';

  const saveBox = (
    <div ref={saving} className="card custom-save" data-dirty={open.length > 0 && !approval ? 'yes' : undefined}>
      {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
      {approval ? (
        <ApproveHere
          id={approval}
          label={draft.name.trim()}
          onApproved={() => void done()}
          onRefused={() => setApproval(null)}
        />
      ) : (
        <>
          <p role="status">
            {copying ? (
              'Not saved yet. Save to make the copy.'
            ) : open.length > 0 ? (
              <>
                {saved && !dirty ? 'Saved, except: ' : 'Not saved: '}
                {open.map(([id, title], i) => (
                  <Fragment key={id}>
                    {i > 0 ? ', ' : null}
                    <a href={`#${id}`} onClick={() => setOpened(id, true)}>
                      {title.toLowerCase()}
                    </a>
                  </Fragment>
                ))}
                .{dirty ? null : open.length > 1 ? ' Each has its own button there.' : ' Its button is in that part.'}
              </>
            ) : saved ? (
              'Saved. It answers like this from the next call.'
            ) : (
              'Everything is saved.'
            )}
          </p>
          <div className="row">
            <Button disabled={!dirty || busy || !draft.name.trim()} onClick={() => void save()}>
              {busy ? 'Saving...' : copying ? 'Save the copy' : 'Save'}
            </Button>
            {dirty ? (
              <Button
                variant="quiet"
                disabled={busy}
                onClick={() => {
                  setCopying(false);
                  setStarter(undefined);
                  setShownProvider(undefined);
                  change(stored);
                }}
              >
                Undo changes
              </Button>
            ) : null}
          </div>
        </>
      )}
    </div>
  );

  return (
    <FoldsProvider value={folds}>
      <div className="customize">
        <header className="custom-head">
          <p className="small">
            <Link href="/roles">Assistants</Link>
          </p>
          <h1>{copying ? `A copy of ${stored.name}` : `Customize ${stored.name}`}</h1>
          <p className="muted">Change it, hear it, talk to it. Nothing changes for callers until you save.</p>
          <nav aria-label="On this page" className="custom-nav">
            {parts.map(([id, title]) => (
              <a key={id} href={`#${id}`} className="chip" onClick={() => setOpened(id, true)}>
                {title}
              </a>
            ))}
          </nav>
        </header>
        {/* The talk comes first, also for the keyboard; it stays mounted when the width changes, so a call goes on. */}
        <aside className="custom-try" aria-label={wide ? 'Try it and save' : 'Try it'}>
          <div className="card custom-now" id="try">
            <div className="custom-now-head">
              {portrait}
              <div>
                <strong className="custom-now-name">{draft.name.trim() || 'No name yet'}</strong>
                <p className="small muted">
                  Speaks as {voiceWords}
                  {picked ? `. ${picked.title}` : ''}
                </p>
              </div>
              {provider?.ready && voiceNow ? (
                <PlayButton
                  id="now"
                  label={`${name} now`}
                  sampler={sampler}
                  onPlay={() =>
                    sampler.play('now', {
                      slug,
                      provider: provider.id,
                      voice: voiceNow,
                      ...(shown.model ? { model: shown.model } : {}),
                      ...(provider.takes_style ? { instructions: shown.style.trim() } : {}),
                      text: line,
                    })
                  }
                />
              ) : null}
            </div>
            <TalkWith
              slug={slug}
              name={name === 'it' ? 'your assistant' : name}
              embedded
              trying={tried}
              portrait={<span hidden />}
            />
            {dirty ? <p className="small muted">You talk to it as it is on this page, saved or not.</p> : null}
          </div>
          {wide ? saveBox : null}
        </aside>
        <div className="custom-parts">
          <VoicePart
            slug={slug}
            draft={shown}
            change={change}
            providers={providers}
            provider={provider}
            onProvider={setShownProvider}
            onKey={() => void readProviders()}
            voices={voices}
            failed={failed}
            line={line}
            onLine={setOwnLine}
            sampler={sampler}
            now={voiceWords}
          />
          <PersonaPart
            draft={draft}
            change={change}
            starters={starters}
            picked={picked}
            onPick={pickStarter}
            fitting={fits && fits.name !== voiceNow ? fits : undefined}
            onFitting={(voice) => provider && change({ provider: provider.id, voice: voice.name, model: '' })}
            canPlay={provider?.ready === true && voiceForLines !== undefined}
            hear={hearStarter}
            sampler={sampler}
          />
          {copying ? null : (
            <FirstWordsPart
              key={`words-${slug}`}
              slug={slug}
              name={name === 'it' ? 'your assistant' : name}
              inside={role.audience === 'inside'}
              hear={hearLine}
            />
          )}
          {copying ? null : (
            <GreetingsPart
              assistant={row.slug}
              slug={slug}
              name={name === 'it' ? 'your assistant' : name}
              inside={role.audience === 'inside'}
              audiences={row.roles.map((one) => one.audience)}
              hear={hearLine}
            />
          )}
          {copying ? null : (
            <SoundPart
              key={`sound-${slug}`}
              slug={slug}
              name={name === 'it' ? 'your assistant' : name}
              voice={
                provider && voiceForLines
                  ? {
                      provider: provider.id,
                      voice: voiceForLines,
                      ...(voiceNow && shown.model ? { model: shown.model } : {}),
                      ...(provider.takes_style && shown.style.trim() ? { instructions: shown.style.trim() } : {}),
                    }
                  : undefined
              }
              sampler={sampler}
            />
          )}
          <CharacterPart
            name={draft.name}
            character={draft.character}
            onChoose={(id) => change({ character: id })}
            library={library}
            reload={reloadLibrary}
          />
          {/* The job it is tried in: which model talks and whether a stronger one thinks behind it (PANT-3537). */}
          {!copying && thinking.view?.front ? (
            <ThinkingFold key={`thinking-${slug}`} slug={slug} view={thinking.view} reload={thinking.reload} />
          ) : null}
          {copying ? null : (
            <WhoPart
              key={role.role}
              assistants={loaded.assistants}
              role={role}
              roleName={nameOfRole(role.role)}
              canCopy={approval === null}
              onCopy={copy}
            />
          )}
        </div>
        {wide ? null : saveBox}
      </div>
    </FoldsProvider>
  );
}
