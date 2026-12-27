// Character (PANT-3532): none, one of this install's library, one of the linked Flayr account or one from a folder,
// side by side with a picture each. A library character is only chosen here and kept with the page's one save. One
// that is not in the library yet is brought in first: from Flayr or the bundled one at once, from a folder on
// Cardea's machine after an approval that shows the path.
import { type ReactNode, useCallback, useEffect, useId, useState } from 'react';
import { OperationError } from '../api/client';
import { untrustedAt } from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { Loading } from '../components/Loading';
import { StatusLine } from '../components/StatusLine';
import { useAsk } from '../meetings/useAsk';
import { FlayrAccount } from '../screens/FlayrAccount';
import { FlayrStill } from '../screens/FlayrCharacters';
import { Fold } from './Fold';

export interface LibraryCharacter {
  id: string;
  name: string;
  adapter: string;
}

/** The install's characters by id, and a way to read them again. */
export function useLibrary(): [LibraryCharacter[] | undefined, () => Promise<void>] {
  const { client } = useServices();
  const [library, setLibrary] = useState<LibraryCharacter[]>();
  const load = useCallback(async () => {
    try {
      const result = await client.call('character.list', {});
      if (result.kind !== 'done') return;
      setLibrary(
        result.data.characters.map((one, i) => ({
          id: one.id,
          adapter: one.adapter,
          name: untrustedAt(result.untrusted, `characters[${i}].name`)?.text ?? one.name ?? one.id,
        })),
      );
    } catch {
      setLibrary((now) => now ?? []);
    }
  }, [client]);
  useEffect(() => void load(), [load]);
  return [library, load];
}

/** The resting picture of a library character. */
export function Portrait({ id, name }: { id: string; name: string }) {
  const { client } = useServices();
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setSrc(undefined);
    (async () => {
      const gallery = await client.call('character.gallery', { id }, { signal });
      if (gallery.kind !== 'done') return;
      const { states } = gallery.data;
      const image = (states.find((row) => row.state === 'idle') ?? states[0])?.image;
      if (!image) return;
      const picture = await client.characterImage({ id }, image, signal);
      if (!signal.aborted) setSrc(picture);
    })().catch(() => {});
    return () => controller.abort();
  }, [client, id]);
  return src ? <img src={src} alt="" /> : <Initial name={name} />;
}

/** The first letter of the name, for no picture. */
export function Initial({ name }: { name: string }) {
  return (
    <span className="portrait-initial" aria-hidden="true">
      {[...name.trim()][0]?.toUpperCase() ?? '?'}
    </span>
  );
}

const messageOf = (error: unknown) =>
  error instanceof OperationError ? error.message : 'That did not work. Try again.';

const BRING_IN = {
  title: 'Bring this character in?',
  detail: 'It joins the characters on this install. No caller sees it until you save.',
  action: 'Bring it in',
} as const;

type Open = 'flayr' | 'folder' | null;

export function CharacterPart({
  name,
  character,
  onChoose,
  library,
  reload,
}: {
  name: string;
  /** The chosen library id; '' for none. */
  character: string;
  onChoose(id: string): void;
  library: LibraryCharacter[] | undefined;
  reload(): Promise<void>;
}) {
  const { client } = useServices();
  const { ask, sheet } = useAsk();
  const base = useId();
  const [open, setOpen] = useState<Open>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [asked, setAsked] = useState<string | null>(null);
  const [folder, setFolder] = useState('');
  const [flayr, setFlayr] = useState<{ id: string; name: string }[] | 'unlinked' | undefined>();

  const seeFlayr = useCallback(async () => {
    setOpen('flayr');
    setProblem(null);
    try {
      const status = await client.call('character.flayr.status', {});
      if (status.kind !== 'done' || !status.data.linked) return setFlayr('unlinked');
      const listed = await client.call('character.flayr.list', {});
      if (listed.kind !== 'done') return;
      setFlayr(
        listed.data.characters.map((one, i) => ({
          id: one.id,
          name: untrustedAt(listed.untrusted, `characters[${i}].name`)?.text ?? one.name,
        })),
      );
    } catch (error) {
      setProblem(messageOf(error));
    }
  }, [client]);

  /** Brings one into the library and chooses it. */
  const bring = async (key: string, input: { flayr: string } | { default: true } | { folder: string }) => {
    setBusy(key);
    setProblem(null);
    try {
      const result = await client.call('character.import', input, { confirm: ask(BRING_IN) });
      if (result.kind === 'pending_approval') return setAsked(result.approval.id);
      await reload();
      onChoose(result.data.id);
    } catch (error) {
      if (!(error instanceof OperationError && error.code === 'confirm_declined')) setProblem(messageOf(error));
    } finally {
      setBusy(null);
    }
  };

  const card = (key: string, id: string, title: string, about: string, picture: ReactNode) => (
    <li key={key} data-chosen={character === id ? 'yes' : undefined}>
      <label>
        <input
          type="radio"
          name={`${base}-character`}
          checked={character === id}
          onChange={() => {
            setOpen(null);
            onChoose(id);
          }}
        />
        <span className="portrait">{picture}</span>
        <strong>{title}</strong>
        <span className="small muted">{about}</span>
      </label>
    </li>
  );
  const way = (key: Exclude<Open, null>, title: string, about: string, picture: ReactNode, onOpen: () => void) => (
    <li key={key} data-chosen={open === key ? 'yes' : undefined}>
      <button
        type="button"
        className="custom-way"
        aria-expanded={open === key}
        onClick={() => (open === key ? setOpen(null) : onOpen())}
      >
        <span className="portrait">{picture}</span>
        <strong>{title}</strong>
        <span className="small muted">{about}</span>
      </button>
    </li>
  );

  return (
    <Fold
      part="character"
      title="Character"
      now={library?.find((one) => one.id === character)?.name ?? (character ? undefined : 'none')}
    >
      <section className="custom-part" aria-labelledby="character-title">
        <header>
          <h2 id="character-title">Character</h2>
          <p className="muted">Its face on this page and on a meeting's camera. It works just as well with none.</p>
        </header>
        {!library ? <Loading what="characters" /> : null}
        <ul className="custom-characters">
          {card('none', '', 'No character', 'Only the voice', <Initial name={name} />)}
          {library?.map((one) =>
            card(
              one.id,
              one.id,
              one.name,
              one.adapter === 'default'
                ? 'Comes with Cardea'
                : one.adapter.includes('flayr')
                  ? 'From Flayr'
                  : 'From a folder',
              <Portrait id={one.id} name={one.name} />,
            ),
          )}
          {library && !library.some((one) => one.adapter === 'default') ? (
            <li>
              <button
                type="button"
                className="custom-way"
                disabled={busy !== null}
                onClick={() => void bring('default', { default: true })}
              >
                <span className="portrait">
                  <svg aria-hidden="true" viewBox="0 0 24 24" className="portrait-sign">
                    <path d="M6 21V8a6 6 0 0 1 12 0v13M3 21h18M14.5 13.5v1.5" />
                  </svg>
                </span>
                <strong>{busy === 'default' ? 'Bringing it in...' : 'The doorway'}</strong>
                <span className="small muted">Comes with Cardea</span>
              </button>
            </li>
          ) : null}
          {way(
            'flayr',
            'From Flayr',
            'Pick one of yours there',
            <svg aria-hidden="true" viewBox="0 0 24 24" className="portrait-sign">
              <circle cx="12" cy="9" r="4" />
              <path d="M4.5 21a7.5 7.5 0 0 1 15 0M19 3v4M17 5h4" />
            </svg>,
            () => void seeFlayr(),
          )}
          {way(
            'folder',
            'From a folder',
            "One you have on Cardea's computer",
            <svg aria-hidden="true" viewBox="0 0 24 24" className="portrait-sign">
              <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2.5h8.5A1.5 1.5 0 0 1 21 9v8.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" />
            </svg>,
            () => setOpen('folder'),
          )}
        </ul>
        {sheet}
        {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
        {open === 'flayr' ? (
          <div className="custom-open">
            {flayr === undefined && !problem ? <Loading what="your Flayr characters" /> : null}
            {flayr === 'unlinked' ? (
              <>
                <FlayrAccount />
                <Button variant="quiet" onClick={() => void seeFlayr()}>
                  I linked it, show my characters
                </Button>
              </>
            ) : null}
            {Array.isArray(flayr) ? (
              flayr.length === 0 ? (
                <p>This Flayr account has no characters yet.</p>
              ) : (
                <ul className="custom-characters" aria-label="Your Flayr characters">
                  {flayr.map((one) => (
                    <li key={one.id}>
                      <button
                        type="button"
                        className="custom-way"
                        disabled={busy !== null}
                        onClick={() => void bring(one.id, { flayr: one.id })}
                      >
                        <span className="portrait">
                          <FlayrStill id={one.id} name={one.name} />
                        </span>
                        <strong>{one.name}</strong>
                        <span className="small muted">{busy === one.id ? 'Bringing it in...' : 'Use this one'}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )
            ) : null}
          </div>
        ) : null}
        {open === 'folder' ? (
          <div className="custom-open">
            <form
              className="custom-field"
              onSubmit={(event) => {
                event.preventDefault();
                if (folder.trim()) void bring('folder', { folder: folder.trim() });
              }}
            >
              <label htmlFor={`${base}-folder`}>Folder on the computer that runs Cardea</label>
              <div className="row">
                <input
                  id={`${base}-folder`}
                  className="field"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={1024}
                  placeholder="The full path of the folder"
                  value={folder}
                  onChange={(event) => setFolder(event.target.value)}
                />
                <Button type="submit" disabled={!folder.trim() || busy !== null || asked !== null}>
                  Bring it in
                </Button>
              </div>
            </form>
            {asked ? (
              <ApproveHere
                id={asked}
                label="character folder"
                onApproved={(data) => {
                  setAsked(null);
                  setOpen(null);
                  const id = (data as { id?: unknown } | undefined)?.id;
                  void reload().then(() => typeof id === 'string' && onChoose(id));
                }}
                onRefused={() => setAsked(null)}
              />
            ) : null}
          </div>
        ) : null}
      </section>
    </Fold>
  );
}
