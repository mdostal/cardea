// The install's linked Flayr account on the Characters screen (s20-flayr-link, D112). "Link Flayr" asks Cardea
// for a device code, shows it and opens Flayr's link page; Cardea polls Flayr and stores the key itself, so the
// key never reaches this page. Unlinking deletes the key and, asked from a browser, waits for approval (D41).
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

const messageOf = (error: unknown) =>
  error instanceof OperationError ? error.message : 'That did not work. Try again.';

/** Only an https page is opened or linked; Cardea already checked it is on Flayr's own host. */
const isHttps = (url: string) => URL.canParse(url) && new URL(url).protocol === 'https:';

export function FlayrAccount() {
  const { client, person } = useServices();
  const [linked, setLinked] = useState<boolean>();
  const [link, setLink] = useState<FlayrLinkStarted>();
  const [note, setNote] = useState<string>();
  const [busy, setBusy] = useState(false);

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
    } finally {
      setBusy(false);
    }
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
        setNote(result.data.revoked ? 'Unlinked. Flayr revoked the key and Cardea deleted it.' : result.data.next);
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
          ? 'Linked. Cardea reads characters from this Flayr account; the key stays on the machine that runs Cardea.'
          : 'Link a Flayr account to import its characters. Cardea gets a read-only key and keeps it to itself.'}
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
          <AddFromFlayr />
          <Button variant="secondary" disabled={busy} onClick={unlink}>
            Unlink Flayr
          </Button>
        </>
      ) : (
        <>
          <Button disabled={busy} onClick={start}>
            Link Flayr
          </Button>
          <details>
            <summary>Use a key instead</summary>
            <p className="muted">
              Paste a Flayr read key at a terminal on the machine that runs Cardea: run <code>cardea setup</code> and
              choose <code>character.flayr</code>. A key is never typed into this page.
            </p>
          </details>
        </>
      )}
      {note && <p role="status">{note}</p>}
    </section>
  );
}
