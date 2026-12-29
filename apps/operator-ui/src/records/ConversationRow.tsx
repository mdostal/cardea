// One conversation in the list (s34, PANT-3817): who and from which number, what about, who handled it with their
// face, how it ended and when. The whole row is one link, and it says whose the conversation is, so it opens whoever is
// chosen. Names, numbers and what it was about are outside text.
import { Link } from 'wouter';
import type { ConversationSummary, Untrusted } from '../api/operations';
import { HandledBy } from '../app/Face';
import { rowProps } from '../app/rows';
import { CheckIcon, EndedIcon, MessageIcon, MissedIcon, PauseIcon } from '../components/icons';
import { StatusLine } from '../components/StatusLine';
import { UntrustedText } from '../components/UntrustedText';
import { PlayButton } from '../customize/PlayButton';
import { readable } from '../screens/PhoneLine';
import { channelName, missedWords, outcomeWords } from './plain';
import { duration, isToday, when } from './text';
import { type RowSound, rowKeyOf } from './useRowSound';
import { listingFits } from './WhoCalled';

type Words = Untrusted[string];

export interface ListedConversation {
  row: ConversationSummary;
  name?: Words;
  about?: Words;
  listed?: Words;
  number?: Words;
}

/** How it ended, in a word. */
export function endOf(row: ConversationSummary): { tone: 'ok' | 'info' | 'warn' | 'plain'; words: string } {
  if (row.missed) return { tone: 'warn', words: 'Missed' };
  if (row.outcome.kind === 'message_taken') return { tone: 'info', words: 'Message left' };
  if (row.outcome.kind === 'forwarded')
    return row.outcome.reached === 'no'
      ? { tone: 'warn', words: 'Put through, not reached' }
      : { tone: 'ok', words: 'Put through' };
  return { tone: 'plain', words: row.type === 'call' ? 'Answered' : 'Finished' };
}

const ICONS = { ok: CheckIcon, info: MessageIcon, plain: EndedIcon };

/** The time in two lines: the day, then the hour. */
export function dayAndTime(iso: string, now: Date): { day: string; time: string } {
  const date = new Date(iso);
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (isToday(iso, now)) return { day: 'Today', time };
  const before = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (isToday(iso, before)) return { day: 'Yesterday', time };
  const year = date.getFullYear() === now.getFullYear() ? {} : ({ year: 'numeric' } as const);
  return { day: date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', ...year }), time };
}

function Who({ item: { row, name, listed, number }, hidden }: { item: ListedConversation; hidden: boolean }) {
  if (name?.text) return <UntrustedText {...name} label="Caller" inline bare />;
  if (listed?.text)
    return (
      <>
        Listed as <UntrustedText {...listed} label="Listed as" inline bare />
      </>
    );
  if (row.type === 'meeting') return 'Meeting';
  if (row.type !== 'call') return channelName(row);
  if (hidden) return 'Hidden for this device';
  return row.number_withheld && !number?.text ? 'Number withheld' : 'Unknown caller';
}

export function ConversationRow({
  item,
  now,
  line,
  by,
  hidden,
  sound,
}: {
  item: ListedConversation;
  now: Date;
  /** The line that was dialled, in the operator's words; left out when there is only one, or one is chosen. */
  line?: string | undefined;
  /** Whether the row says who handled it: only when several are listed. */
  by: boolean;
  /** This device may not read names and numbers. */
  hidden: boolean;
  /** Plays a recorded call; one at a time over the whole list. */
  sound?: RowSound;
}) {
  const { row, name, about, number, listed } = item;
  const end = endOf(row);
  const Icon = end.tone === 'warn' ? (row.missed ? MissedIcon : PauseIcon) : ICONS[end.tone];
  const { day, time } = dayAndTime(row.ended_at, now);
  const kind = name?.text && row.type !== 'call' ? channelName(row) : '';
  // A call the operator's agent at another service took says so ("Answered at Retell").
  const elsewhere = row.channel_id.startsWith('phone_agent.') ? channelName(row) : '';
  const under = [number?.text ? readable(number.text) : kind, line, elsewhere].filter(Boolean).join(' · ');
  const why = row.missed ? missedWords(row.missed).replace(/^Missed: /, '') : '';
  const reason = row.outcome.kind === 'ended' && row.outcome.why !== 'completed' ? outcomeWords(row.outcome) : '';
  return (
    <li
      className="convo"
      data-call={row.id}
      data-by={row.receptionist}
      data-type={row.type}
      data-outcome={row.outcome.kind}
      {...(row.missed ? { 'data-missed': row.missed } : {})}
      {...rowProps()}
    >
      <Link href={`/calls/${encodeURIComponent(row.id)}?of=${encodeURIComponent(row.receptionist)}`}>
        <span className="convo-who">
          <strong className="convo-name">
            <Who item={item} hidden={hidden} />
          </strong>
          {under ? (
            <span className="small muted convo-number">
              {under}
              {number?.text && row.number_check === 'verified' ? ' · verified' : ''}
            </span>
          ) : null}
          {name?.text && listed?.text && !listingFits(name.text, listed.text) ? (
            <span className="small muted convo-listed">
              Listed as <UntrustedText {...listed} label="Listed as" inline bare />
            </span>
          ) : null}
        </span>
        <span className="convo-about">
          {why ? (
            <span className="muted">{why[0]?.toUpperCase() + why.slice(1)}</span>
          ) : about?.text ? (
            <UntrustedText text={about.text} source="summary" label="About" inline bare />
          ) : (
            <span className="muted">{reason}</span>
          )}
        </span>
        {by ? <HandledBy slug={row.receptionist} /> : null}
        <span className={`convo-end ${end.tone}`}>
          <Icon />
          {end.words}
        </span>
        <time className="convo-time small muted" dateTime={row.ended_at} title={when(row.ended_at, now)}>
          <span>{day} </span>
          <span>
            {time}
            {row.missed ? '' : ` · ${duration(row.started_at, row.ended_at)}`}
          </span>
        </time>
      </Link>
      {sound && row.has_audio && !hidden ? (
        <>
          <PlayButton
            id={rowKeyOf(row.receptionist, row.id)}
            label={`the recording from ${day}, ${time}`}
            sampler={sound}
            onPlay={() => sound.toggle(row.receptionist, row.id)}
          />
          {sound.problem && sound.at === rowKeyOf(row.receptionist, row.id) ? (
            <StatusLine tone="warn">{sound.problem}</StatusLine>
          ) : null}
        </>
      ) : null}
    </li>
  );
}
