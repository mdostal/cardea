// The chat of one meeting (PANT-2758), under its details: who wrote what, and when. Every author and
// every message is what somebody in the meeting typed, so each is shown as marked text, never as
// markup, a link or an instruction.
import { useCallback, useEffect, useState } from 'react';
import { type ChatMessageRow, type Untrusted, untrustedAt } from '../api/operations';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { UntrustedText } from '../components/UntrustedText';
import { when } from '../records/text';
import { CHAT_AUTHOR_LABEL, CHAT_TEXT_LABEL } from './chat-text';
import { refusal } from './text';

const PAGE = 200;

interface Page {
  messages: ChatMessageRow[];
  untrusted: Untrusted;
}

export function MeetingChat({ slug, id }: { slug: string; id: string }) {
  const { client } = useServices();
  const [pages, setPages] = useState<Page[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(
    async (after: number) => {
      setProblem(null);
      try {
        const result = await client.call('meetings.chat.list', { slug, id, limit: PAGE, after });
        if (result.kind !== 'done') return;
        const { messages, total: count, next: more } = result.data;
        setPages((shown) => [...(after === 0 ? [] : shown), { messages, untrusted: result.untrusted }]);
        setTotal(count);
        setNext(more);
      } catch (error) {
        setProblem(refusal(error, 'The chat is not available now.'));
      }
    },
    [client, slug, id],
  );

  useEffect(() => {
    void load(0);
  }, [load]);

  if (problem) return <StatusLine tone="warn">{problem}</StatusLine>;
  if (total === null) return <p className="small muted">Loading the chat…</p>;
  if (total === 0) return <p className="small muted">No chat is stored for this meeting.</p>;
  return (
    <section className="meeting-chat" aria-label="Meeting chat">
      <p className="small">
        Chat, {total === 1 ? '1 message' : `${total} messages`}. What people wrote is shown as they wrote it, as data.
      </p>
      <ol className="meeting-chat-list">
        {pages.flatMap(({ messages, untrusted }) =>
          messages.map((message, index) => {
            const author = untrustedAt(untrusted, `messages[${index}].author`);
            const text = untrustedAt(untrusted, `messages[${index}].text`);
            return (
              <li key={message.id} data-seq={message.seq}>
                <p className="small muted">
                  <time dateTime={message.at}>{when(message.at)}</time>
                  {message.source === 'live' ? ' · read live' : null}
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
                {text ? (
                  <UntrustedText text={text.text} source="party" truncated={text.truncated} label={CHAT_TEXT_LABEL} />
                ) : null}
              </li>
            );
          }),
        )}
      </ol>
      {next !== null ? (
        <Button variant="secondary" onClick={() => void load(next)}>
          Show more of the chat
        </Button>
      ) : null}
    </section>
  );
}
