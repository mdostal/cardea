// "Add from Flayr" and "Refresh from Flayr" on the Characters screen (s20-flayr-pick-import). The linked account's
// characters are listed with their stills, fetched by the receptionist, which checks the bytes; picking one imports
// it into the library after a confirmation (decision 6), and wearing it still asks. A refresh first shows what would
// change, then only asks: the person can approve the previewed change here, including for characters in use.
// Flayr's names and changes are outside text, shown only as text (D38, D47). Nothing here spends money on Flayr.
import { useEffect, useState } from 'react';
import { OperationError } from '../api/client';
import type { OperationOutput, UntrustedText as UntrustedValue } from '../api/operations';
import { untrustedAt } from '../api/operations';
import { ApproveHere } from '../app/ApproveHere';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { UntrustedText } from '../components/UntrustedText';
import { useAsk } from '../meetings/useAsk';

const messageOf = (error: unknown, fallback: string) => (error instanceof OperationError ? error.message : fallback);

/** A data URL the page may show: only a PNG, JPEG or WebP image. */
const isImage = (preview: string | null | undefined): preview is string =>
  typeof preview === 'string' && /^data:image\/(?:png|jpeg|webp);base64,/.test(preview);

/** The outside text at `path`, from the envelope, or from `value` when a fake left it in the data. */
function outside(untrusted: Record<string, UntrustedValue>, path: string, value: string): UntrustedValue {
  return untrustedAt(untrusted, path) ?? { text: value, source: 'operator', truncated: false };
}

/** The linked account's characters with their stills; picking one imports it into the library. */
/** `opened` shows the list at once, as right after a key was pasted (PANT-3536). */
export function AddFromFlayr({ opened = false }: { opened?: boolean } = {}) {
  const { client } = useServices();
  const { ask, sheet } = useAsk();
  const [open, setOpen] = useState(opened);
  const [characters, setCharacters] = useState<{ id: string; name: UntrustedValue }[]>();
  const [busy, setBusy] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const [imported, setImported] = useState<UntrustedValue>();

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setProblem(undefined);
    client.call('character.flayr.list', {}, { signal: controller.signal }).then(
      (listed) => {
        if (listed.kind !== 'done' || controller.signal.aborted) return;
        setCharacters(
          listed.data.characters.map((one, i) => ({
            id: one.id,
            name: outside(listed.untrusted, `characters[${i}].name`, one.name),
          })),
        );
      },
      (error) => {
        if (!controller.signal.aborted) setProblem(messageOf(error, 'Could not read the Flayr characters. Try again.'));
      },
    );
    return () => controller.abort();
  }, [client, open]);

  async function pick(id: string) {
    setBusy(id);
    setProblem(undefined);
    setImported(undefined);
    try {
      const result = await client.call(
        'character.import',
        { flayr: id },
        {
          confirm: ask({
            title: 'Import this character?',
            detail: 'It joins the characters on this install. No assistant wears it yet.',
            action: 'Import it',
          }),
        },
      );
      if (result.kind === 'done') setImported(outside(result.untrusted, 'name', result.data.name));
    } catch (error) {
      if (!(error instanceof OperationError && error.code === 'confirm_declined'))
        setProblem(messageOf(error, 'Could not import the character. Try again.'));
    } finally {
      setBusy(undefined);
    }
  }

  if (!open)
    return (
      <Button variant="secondary" onClick={() => setOpen(true)}>
        Add from Flayr
      </Button>
    );
  return (
    <section className="stack" aria-label="Add from Flayr">
      <h3>Add from Flayr</h3>
      {!characters && !problem && <p role="status">Loading Flayr characters…</p>}
      {characters?.length === 0 && <p className="muted">This Flayr account has no characters yet.</p>}
      <ul className="character-grid">
        {characters?.map((one) => (
          <li className="character-card stack" key={one.id}>
            <FlayrStill id={one.id} name={one.name.text} />
            <UntrustedText inline {...one.name} label="Flayr character" />
            <Button disabled={busy !== undefined} onClick={() => void pick(one.id)}>
              {busy === one.id ? 'Importing…' : 'Import'}
            </Button>
          </li>
        ))}
      </ul>
      {sheet}
      {problem && <p role="alert">{problem}</p>}
      {imported && (
        <p role="status">
          Imported <UntrustedText inline {...imported} label="Imported character" /> into the library. No assistant
          wears it until you give it one, which asks for approval.
        </p>
      )}
      <Button variant="secondary" disabled={busy !== undefined} onClick={() => setOpen(false)}>
        Close
      </Button>
    </section>
  );
}

/** A Flayr character's hero picture, as the receptionist checked and sent it. */
export function FlayrStill({ id, name }: { id: string; name: string }) {
  const { client } = useServices();
  const [src, setSrc] = useState<string | null>();
  useEffect(() => {
    const controller = new AbortController();
    client.call('character.flayr.still', { id }, { signal: controller.signal }).then(
      (still) => {
        if (controller.signal.aborted) return;
        setSrc(still.kind === 'done' && isImage(still.data.preview) ? still.data.preview : null);
      },
      () => {
        if (!controller.signal.aborted) setSrc(null);
      },
    );
    return () => controller.abort();
  }, [client, id]);
  if (src === undefined) return <p className="muted">Loading image…</p>;
  if (src === null) return <p className="muted">No picture</p>;
  return <img src={src} alt={`Still of ${name}`} />;
}

type Changes = OperationOutput<'character.flayr.changes'>;

/** "Refresh from Flayr" on a library character: what would change, then a request that waits for approval. */
export function RefreshFromFlayr({ id, name }: { id: string; name: string }) {
  const { client } = useServices();
  const [changes, setChanges] = useState<{ data: Changes; preview: UntrustedValue }>();
  const [asked, setAsked] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [note, setNote] = useState<string>();

  async function look() {
    setBusy(true);
    setProblem(undefined);
    setNote(undefined);
    try {
      const result = await client.call('character.flayr.changes', { id });
      if (result.kind === 'done')
        setChanges({ data: result.data, preview: outside(result.untrusted, 'preview', result.data.preview) });
    } catch (error) {
      setProblem(messageOf(error, 'Could not read the character from Flayr. Try again.'));
    } finally {
      setBusy(false);
    }
  }

  async function ask() {
    if (!changes) return;
    setBusy(true);
    setProblem(undefined);
    try {
      const result = await client.call('character.refresh', { id, expect: changes.data.expect });
      if (result.kind === 'pending_approval') setAsked(result.approval.id);
      else close('Refreshed.');
    } catch (error) {
      setProblem(messageOf(error, 'Could not ask for the refresh. Try again.'));
    } finally {
      setBusy(false);
    }
  }

  function close(message?: string) {
    setChanges(undefined);
    setAsked(undefined);
    setNote(message);
  }

  if (!changes)
    return (
      <div className="stack">
        <Button variant="secondary" disabled={busy} onClick={() => void look()}>
          {busy ? 'Reading Flayr…' : 'Refresh from Flayr'}
        </Button>
        {problem && <p role="alert">{problem}</p>}
        {note && <p role="status">{note}</p>}
      </div>
    );
  const worn = changes.data.worn_by.length > 0;
  return (
    <section className="stack" aria-label={`Refresh ${name}`}>
      <h4>What a refresh changes</h4>
      <UntrustedText {...changes.preview} label="Changes from Flayr" />
      {problem && <p role="alert">{problem}</p>}
      {changes.data.changed.length === 0 ? (
        <Button variant="secondary" onClick={() => close()}>
          Close
        </Button>
      ) : asked ? (
        <div className="stack">
          <p role="status">Waiting for approval.</p>
          {worn && (
            <p>This changes what callers see and hear for these assistants: {changes.data.worn_by.join(', ')}.</p>
          )}
          <ApproveHere id={asked} label="refresh" onApproved={() => close('Refreshed.')} onRefused={() => close()} />
        </div>
      ) : (
        <div className="row">
          <Button disabled={busy} onClick={() => void ask()}>
            {busy ? 'Asking…' : 'Ask for approval'}
          </Button>
          <Button variant="secondary" disabled={busy} onClick={() => close()}>
            Cancel
          </Button>
        </div>
      )}
    </section>
  );
}
