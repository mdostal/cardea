// What was said with the words typed in the search box (PANT-4255), from `conversations.search`: each line with who said
// it and when, and a link that opens the conversation at that line. It stands over the list of conversations, which looks
// in names, numbers and what a conversation was about. The lines are outside text.
import { Link } from 'wouter';
import { OperationError } from '../api/client';
import {
  type ConversationFilter,
  type ConversationKind,
  type SaidLine,
  type Untrusted,
  untrustedAt,
} from '../api/operations';
import { HandledBy } from '../app/Face';
import { rowProps } from '../app/rows';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { clockTime } from '../components/Transcript';
import { UntrustedCard, UntrustedText } from '../components/UntrustedText';
import { CALLS_MARK } from './CallRow';
import { dayAndTime } from './ConversationRow';
import { when } from './text';
import { type Pages, usePages } from './usePages';

type Words = Untrusted[string];

interface Listed {
  row: SaidLine;
  text?: Words;
  speaker?: Words;
  name?: Words;
  title?: Words;
}

interface SaidPage {
  lines: Listed[];
  found: number;
  conversations: number;
  waiting: number;
  next: string | null;
}

/** The first few, so the list of conversations stays in sight; then a page at a time. */
const FIRST = 5;
const MORE = 50;

export function useSaid(
  slugs: string[],
  words: string,
  asked: ConversationFilter,
  kind: ConversationKind | null,
): Pages<SaidPage> {
  const { client } = useServices();
  const { search: _, limit: __, ...narrowed } = asked;
  const looking = words.length > 1 && slugs.length > 0;
  return usePages<SaidPage>(slugs.join(' '), looking ? JSON.stringify([words, narrowed, kind]) : '', async (cursor) => {
    if (!looking) return { lines: [], found: 0, conversations: 0, waiting: 0, next: null };
    const result = await client.call('conversations.search', {
      slugs,
      words,
      ...narrowed,
      ...(kind ? { types: [kind] } : {}),
      limit: cursor ? MORE : FIRST,
      ...(cursor ? { cursor } : {}),
    });
    if (result.kind !== 'done') throw new Error('not read');
    const { data, untrusted } = result;
    return {
      ...data,
      lines: data.lines.map((row, i) => {
        const at = (field: string) => untrustedAt(untrusted, `lines[${i}].${field}`);
        return { row, text: at('text'), speaker: at('speaker'), name: at('caller_name'), title: at('meeting_title') };
      }),
    };
  });
}

const WRITTEN = { note: 'Notes', action: 'Action item', own_note: 'Your note' } as const;

function Who({ line: { row, speaker, name } }: { line: Listed }) {
  if (row.kind !== 'said') return WRITTEN[row.kind];
  if (row.role === 'operator') return 'You';
  if (row.role === 'assistant') return 'Receptionist';
  const given = speaker?.text ? speaker : name;
  if (given?.text) return <UntrustedText {...given} label="Said by" inline bare />;
  return row.type === 'meeting' ? 'Somebody in the meeting' : 'Caller';
}

function Row({ line, now, by }: { line: Listed; now: Date; by: boolean }) {
  const { row, text, title } = line;
  const { day, time } = dayAndTime(row.started_at, now);
  const at = row.line === null ? '' : `&at=${row.line}`;
  return (
    <li className="convo said" data-kind={row.kind} data-call={row.conversation} {...rowProps()}>
      <Link href={`/calls/${encodeURIComponent(row.conversation)}?of=${encodeURIComponent(row.receptionist)}${at}`}>
        <span className="convo-who">
          <strong className="convo-name">
            <Who line={line} />
          </strong>
          {title?.text ? (
            <span className="small muted convo-listed">
              <UntrustedText {...title} label="Meeting" inline bare />
            </span>
          ) : null}
        </span>
        <span className="convo-about">
          {text ? (
            <UntrustedText {...text} source={row.kind === 'said' ? 'party' : 'summary'} label="Line" inline bare />
          ) : null}
        </span>
        {by ? <HandledBy slug={row.receptionist} /> : null}
        <time className="convo-time small muted" dateTime={row.started_at} title={when(row.started_at, now)}>
          <span>{day} </span>
          <span>
            {time}
            {row.at_ms === null ? '' : ` · at ${clockTime(row.at_ms)}`}
          </span>
        </time>
      </Link>
    </li>
  );
}

const many = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;

export function SaidLines({ said, now, by }: { said: Pages<SaidPage>; now: Date; by: boolean }) {
  const first = said.pages?.[0];
  // A device that may not read transcripts has the list only.
  if (said.failed && said.error instanceof OperationError && said.error.code === 'forbidden') return null;
  if (said.failed)
    return (
      <div className="failed">
        <StatusLine tone="warn">What was said could not be searched.</StatusLine>
        <Button variant="secondary" onClick={said.retry}>
          Try again
        </Button>
      </div>
    );
  if (!first || (first.found === 0 && first.waiting === 0)) return null;
  const lines = said.pages?.flatMap((page) => page.lines) ?? [];
  return (
    <section aria-labelledby="said-title" className="said-lines">
      <h2 id="said-title">What was said</h2>
      <p className="small muted" role="status">
        {first.found === 0
          ? 'Nothing yet.'
          : `${many(first.found, 'line', 'lines')} in ${many(first.conversations, 'conversation', 'conversations')}.`}
        {first.waiting > 0
          ? ` ${many(first.waiting, 'conversation is', 'conversations are')} still being made ready to search.`
          : ''}
      </p>
      {lines.length > 0 ? (
        <UntrustedCard mark={CALLS_MARK}>
          <ul className="convos" aria-label="What was said" aria-busy={said.busy} data-several={by || undefined}>
            {lines.map((line, i) => (
              <Row
                // biome-ignore lint/suspicious/noArrayIndexKey: a line of the notes has no id; the list only grows.
                key={`${line.row.receptionist} ${line.row.conversation} ${line.row.kind} ${line.row.line ?? ''} ${i}`}
                line={line}
                now={now}
                by={by}
              />
            ))}
          </ul>
        </UntrustedCard>
      ) : null}
      {said.moreFailed ? <StatusLine tone="warn">More lines could not be read.</StatusLine> : null}
      {said.more ? (
        <Button variant="secondary" onClick={said.more}>
          Show more lines
        </Button>
      ) : null}
    </section>
  );
}
