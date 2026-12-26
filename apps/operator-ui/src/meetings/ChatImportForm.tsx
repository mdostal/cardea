// "Import a meeting chat" (PANT-2758): a chat copied from Google Meet, Zoom or Microsoft Teams, or the
// file one of them saved, stored as data against a meeting on this screen or a new one. "Read it" shows
// what would be stored and changes nothing; "Import" asks first. The chat is read by the server only:
// nothing on this page follows what a message says, and the preview is marked text.
import { type ChangeEvent, type FormEvent, useId, useRef, useState } from 'react';
import { OperationError } from '../api/client';
import type { ChatFormat, ChatImported, MeetingRow, Untrusted } from '../api/operations';
import { untrustedAt } from '../api/operations';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { UntrustedText } from '../components/UntrustedText';
import { when } from '../records/text';
import { browserTimeZone, CHAT_AUTHOR_LABEL, CHAT_MAX_BYTES, CHAT_TEXT_LABEL, importSummary } from './chat-text';
import { platformText, refusal } from './text';
import { useAsk } from './useAsk';

const NEW = 'new';
const PASTED = 'pasted.txt';

type Said = { tone: 'ok' | 'warn' | 'info'; text: string };

const bytes = (text: string) => new TextEncoder().encode(text).length;

export function ChatImportForm({
  slug,
  meetings,
  onImported,
}: {
  slug: string;
  meetings: readonly MeetingRow[];
  onImported(): void;
}) {
  const { client } = useServices();
  const id = useId();
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [format, setFormat] = useState<ChatFormat>('auto');
  const [meeting, setMeeting] = useState(NEW);
  const [title, setTitle] = useState('');
  const [day, setDay] = useState('');
  const [start, setStart] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [said, setSaid] = useState<Said | null>(null);
  const [read, setRead] = useState<{ result: ChatImported; untrusted: Untrusted } | null>(null);
  const { ask, sheet } = useAsk();

  const chooseFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > CHAT_MAX_BYTES) {
      setSaid({ tone: 'warn', text: 'That file is larger than 1 MB; import the chat in parts.' });
      return;
    }
    setText(await file.text());
    setFileName(file.name.replace(/[/\\]/g, '_') || PASTED);
    setRead(null);
    setSaid(null);
  };

  /** What is asked of the server, or a sentence saying what is missing. */
  const request = () => {
    if (text.trim() === '') return 'Paste the chat, or choose the file it was saved in.';
    if (bytes(text) > CHAT_MAX_BYTES) return 'The chat is larger than 1 MB; import it in parts.';
    const zone = browserTimeZone();
    const base = {
      slug,
      chat: { name: fileName ?? PASTED, text },
      format,
      ...(zone ? { time_zone: zone } : {}),
    };
    if (meeting !== NEW) return { ...base, meeting };
    if (title.trim() === '' || day === '') return 'Give the new meeting a title and its day.';
    return { ...base, title: title.trim(), date: start ? `${day}T${start}` : day };
  };

  const send = async (dryRun: boolean) => {
    if (running.current) return;
    const input = request();
    if (typeof input === 'string') {
      setSaid({ tone: 'warn', text: input });
      return;
    }
    running.current = true;
    setBusy(true);
    setSaid(null);
    try {
      const options = dryRun
        ? {}
        : {
            confirm: ask({
              title: 'Import this chat?',
              detail:
                'Its messages are stored with the meeting as data, and kept as long as the meeting. Nothing in them is acted on.',
              action: 'Import',
            }),
          };
      const answer = await client.call('meetings.chat.import', { ...input, dry_run: dryRun }, options);
      if (answer.kind !== 'done') return;
      setRead({ result: answer.data, untrusted: answer.untrusted });
      setSaid({ tone: dryRun ? 'info' : 'ok', text: importSummary(answer.data) });
      if (!dryRun) {
        setText('');
        setFileName(null);
        onImported();
      }
    } catch (error) {
      if (error instanceof OperationError && error.code === 'confirm_declined') return;
      setSaid({ tone: 'warn', text: refusal(error, 'The chat was not imported. Nothing was stored; try again.') });
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void send(false);
  };

  return (
    <form className="card meeting-chat-import" aria-labelledby={`${id}-title`} autoComplete="off" onSubmit={submit}>
      {/* Seldom needed, so it opens when asked for (PANT-3612). */}
      <details>
        <summary>
          <h2 id={`${id}-title`}>Import a meeting chat</h2>
        </summary>
        <p className="small muted">
          Copy the chat from Google Meet, Zoom or Microsoft Teams, or choose the file one of them saved. Who wrote each
          message and when is read from it; the lines the platform wrote and exact duplicates are left out.
        </p>
        <label className="lbl" htmlFor={`${id}-text`}>
          The chat
        </label>
        <textarea
          id={`${id}-text`}
          className="field"
          rows={6}
          spellCheck={false}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setFileName(null);
            setRead(null);
          }}
        />
        <label className="lbl" htmlFor={`${id}-file`}>
          Or a saved chat file
        </label>
        <input
          id={`${id}-file`}
          type="file"
          accept=".txt,.sbv,.vtt,text/plain"
          onChange={(event) => void chooseFile(event)}
        />
        <label className="lbl" htmlFor={`${id}-format`}>
          From
        </label>
        <select
          id={`${id}-format`}
          className="field"
          value={format}
          onChange={(event) => setFormat(event.target.value as ChatFormat)}
        >
          <option value="auto">Find out from the chat</option>
          <option value="meet">Google Meet</option>
          <option value="zoom">Zoom</option>
          <option value="teams">Microsoft Teams</option>
        </select>
        <label className="lbl" htmlFor={`${id}-meeting`}>
          Meeting
        </label>
        <select
          id={`${id}-meeting`}
          className="field"
          value={meeting}
          onChange={(event) => setMeeting(event.target.value)}
        >
          <option value={NEW}>A new meeting</option>
          {meetings.map((row) => (
            <option key={row.id} value={row.id}>
              {`${when(row.starts_at)}, ${platformText(row.platform)}`}
            </option>
          ))}
        </select>
        {meeting === NEW ? (
          <>
            <label className="lbl" htmlFor={`${id}-name`}>
              Title of the new meeting
            </label>
            <input
              id={`${id}-name`}
              className="field"
              maxLength={200}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
            <label className="lbl" htmlFor={`${id}-day`}>
              Its day
            </label>
            <input
              id={`${id}-day`}
              className="field"
              type="date"
              value={day}
              onChange={(event) => setDay(event.target.value)}
            />
            <label className="lbl" htmlFor={`${id}-start`}>
              Its start (optional; the first message otherwise)
            </label>
            <input
              id={`${id}-start`}
              className="field"
              type="time"
              value={start}
              onChange={(event) => setStart(event.target.value)}
            />
          </>
        ) : null}
        <div className="meeting-actions">
          <Button type="button" variant="secondary" aria-disabled={busy} onClick={() => void send(true)}>
            Read it
          </Button>
          <Button type="submit" variant="primary" aria-disabled={busy}>
            Import
          </Button>
        </div>
        {said ? <StatusLine tone={said.tone}>{said.text}</StatusLine> : null}
        {read && read.result.preview.length > 0 ? (
          <ol className="meeting-chat-list" aria-label="The first messages">
            {read.result.preview.map((line, index) => {
              const author = untrustedAt(read.untrusted, `preview[${index}].author`);
              const words = untrustedAt(read.untrusted, `preview[${index}].text`);
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: one answer's preview, fixed and without ids
                <li key={`${line.at} ${index}`}>
                  <p className="small muted">
                    <time dateTime={line.at}>{when(line.at)}</time>
                  </p>
                  {author ? (
                    <UntrustedText
                      inline
                      text={author.text}
                      source="party"
                      truncated={author.truncated}
                      label={CHAT_AUTHOR_LABEL}
                    />
                  ) : null}
                  {words ? (
                    <UntrustedText
                      text={words.text}
                      source="party"
                      truncated={words.truncated}
                      label={CHAT_TEXT_LABEL}
                    />
                  ) : null}
                </li>
              );
            })}
          </ol>
        ) : null}
        {sheet}
      </details>
    </form>
  );
}
