// The install's linked Flayr account on the Characters screen (s20-flayr-link, D112). "Link Flayr" asks Cardea
// for a device code, shows it and opens Flayr's link page; Cardea polls Flayr and stores the key itself, so the
// key never reaches this page. Unlinking deletes the key and, asked from a browser, waits for approval (D41).
// While Flayr cannot start links, a signed-in person pastes a read key instead (PANT-3536, D110): it goes out once,
// to Cardea's key route, which tries it with one read and keeps it; the page forgets it once it is kept.
import { useEffect, useState } from 'react';
import { OperationError } from '../api/client';
import type { FlayrLinkStarted, FlayrLinkState } from '../api/person';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { AddFromFlayr } from './FlayrCharacters';

/** How often the page asks Cardea how the link stands; Cardea polls Flayr at Flayr's own pace. */
export const FLAYR_POLL_MS = 3000;

const ENDED: Record<Exclude<FlayrLinkState, 'waiting' | 'linked'>, string> = {
  expired: 'The code ran out before it was approved. Nothing was stored. Start again.',
  denied: 'The link was turned down on Flayr. Nothing was stored.',
  failed: 'Flayr ended the link. Nothing was stored. Start again, or use a key instead.',
};

/** Where Flayr makes keys. */
export const FLAYR_KEYS_PAGE = 'https://flayr.social/developers';

/** Cardea's words for a Flayr that has no device link yet; the key field opens with them. */
const CANNOT_LINK = 'Flayr cannot start links yet. Paste a read key instead.';

const connected = (characters: number) => `Connected, ${characters} face${characters === 1 ? '' : 's'}`;

const messageOf = (error: unknown) =>
  error instanceof OperationError ? error.message : 'That did not work. Try again.';

/** Only an https page is opened or linked; Cardea already checked it is on Flayr's own host. */
const isHttps = (url: string) => URL.canParse(url) && new URL(url).protocol === 'https:';

/** Unlink when no account was linked: the page names its own button, not the terminal's command (PANT-3649). */
export const NOTHING_LINKED = 'No Flayr account was linked. Press Link Flayr to link one.';

export function FlayrAccount() {
  const { client, person } = useServices();
  const [linked, setLinked] = useState<boolean>();
  const [link, setLink] = useState<FlayrLinkStarted>();
  const [note, setNote] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [keyOpen, setKeyOpen] = useState(false);
  const [key, setKey] = useState('');
  /** Flayr's scopes for a pasted key that can do more than read, while the person decides. */
  const [wide, setWide] = useState<string[]>();
  /** The character list opens by itself right after a key was kept. */
  const [listOpen, setListOpen] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    client.call('character.flayr.status', {}, { signal: controller.signal }).then(
      (result) => {
        if (result.kind === 'done' && !controller.signal.aborted) setLinked(result.data.linked);
      },
      () => {},
    );
    return () => controller.abort();
  }, [client]);

  useEffect(() => {
    if (!link) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      try {
        const state = await person.flayrLinkState(link.id);
        if (stopped) return;
        if (state === 'waiting') {
          timer = setTimeout(check, FLAYR_POLL_MS);
          return;
        }
        setLink(undefined);
        if (state === 'linked') {
          setLinked(true);
          setNote('Linked. The Flayr key is stored on the machine that runs Cardea.');
        } else setNote(ENDED[state]);
      } catch (error) {
        if (stopped) return;
        setLink(undefined);
        setNote(messageOf(error));
      }
    };
    timer = setTimeout(check, FLAYR_POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [link, person]);

  async function start() {
    setBusy(true);
    setNote(undefined);
    try {
      const started = await person.startFlayrLink();
      setLink(started);
      if (isHttps(started.verification_uri_complete)) {
        try {
          window.open(started.verification_uri_complete, '_blank', 'noopener,noreferrer');
        } catch {
          // A blocked pop-up: the link and the code below are still shown.
        }
      }
    } catch (error) {
      setNote(messageOf(error));
      if (error instanceof OperationError && error.message === CANNOT_LINK) setKeyOpen(true);
    } finally {
      setBusy(false);
    }
  }

  async function giveKey(goOn = false) {
    const typed = key.trim();
    if (typed === '') {
      setNote('Paste the key first.');
      return;
    }
    setBusy(true);
    setNote(undefined);
    try {
      const given = await person.giveFlayrKey(typed, goOn);
      if (!given.stored) {
        setWide(given.scopes);
        return;
      }
      setKey('');
      setWide(undefined);
      setKeyOpen(false);
      setLinked(true);
      setListOpen(true);
      setNote(connected(given.characters));
    } catch (error) {
      setWide(undefined);
      setNote(messageOf(error));
    } finally {
      setBusy(false);
    }
  }

  function narrower() {
    setKey('');
    setWide(undefined);
    setNote(`Make a key that can only read at ${FLAYR_KEYS_PAGE}, then paste it here.`);
  }

  async function unlink() {
    setBusy(true);
    setNote(undefined);
    try {
      const result = await client.call('character.flayr.unlink', {});
      if (result.kind === 'pending_approval') {
        setNote('Unlinking waits for approval on the Approvals screen.');
      } else {
        setLinked(false);
        // The answer's `next` is the terminal's wording; the page names its own button (PANT-3649).
        setNote(
          result.data.revoked
            ? 'Unlinked. Flayr revoked the key and Cardea deleted it.'
            : result.data.unlinked
              ? result.data.next
              : NOTHING_LINKED,
        );
      }
    } catch (error) {
      setNote(messageOf(error));
    } finally {
      setBusy(false);
    }
  }

  if (linked === undefined) return null;
  return (
    <section className="stack" aria-label="Flayr account">
      <h2>Flayr account</h2>
      <p className="muted">
        {linked
          ? 'Linked. Cardea reads faces from this Flayr account; the key stays on the machine that runs Cardea.'
          : 'Link a Flayr account to import its faces. Cardea gets a read-only key and keeps it to itself.'}
      </p>
      {link ? (
        <div className="stack">
          <p>Type this code on Flayr's link page:</p>
          <p>
            <strong>{link.user_code}</strong>
          </p>
          {isHttps(link.verification_uri_complete) && (
            <a href={link.verification_uri_complete} target="_blank" rel="noopener noreferrer">
              Open Flayr's link page
            </a>
          )}
          <p className="muted" role="status">
            Waiting for Flayr. The code runs out at {new Date(link.expires_at).toLocaleTimeString()}.
          </p>
        </div>
      ) : linked ? (
        <>
          <AddFromFlayr opened={listOpen} />
          <Button variant="secondary" disabled={busy} onClick={unlink}>
            Unlink Flayr
          </Button>
        </>
      ) : (
        <>
          <Button disabled={busy} onClick={start}>
            Link Flayr
          </Button>
          <details open={keyOpen} onToggle={(event) => setKeyOpen(event.currentTarget.open)}>
            <summary>Use a key instead</summary>
            <form
              className="stack"
              aria-label="Flayr key"
              onSubmit={(event) => {
                event.preventDefault();
                void giveKey();
              }}
            >
              <p className="muted">
                Make a key that can only read on{' '}
                <a href={FLAYR_KEYS_PAGE} target="_blank" rel="noopener noreferrer">
                  Flayr's developer page
                </a>{' '}
                ({FLAYR_KEYS_PAGE}), then paste it here. Cardea tries it with one read and keeps it on the machine that
                runs Cardea; it is never shown again.
              </p>
              <label className="stack">
                <span>Flayr read key</span>
                <input
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={key}
                  disabled={busy}
                  onChange={(event) => {
                    setKey(event.target.value);
                    setWide(undefined);
                  }}
                />
              </label>
              {wide ? (
                <div className="stack" role="alert">
                  <p>Flayr says this key can do more than read ({wide.join(', ')}). Cardea only reads faces with it.</p>
                  <Button disabled={busy} onClick={() => void giveKey(true)}>
                    Use this key anyway
                  </Button>
                  <Button variant="secondary" disabled={busy} onClick={narrower}>
                    Make a narrower key
                  </Button>
                </div>
              ) : (
                <Button type="submit" disabled={busy}>
                  Connect
                </Button>
              )}
            </form>
          </details>
        </>
      )}
      {note && <p role="status">{note}</p>}
    </section>
  );
}
