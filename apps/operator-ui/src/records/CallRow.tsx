// One ended call of one receptionist, as Home shows it: who called and what about, both the caller's own words, then
// when, where and how it ended (PANT-3425). The list over all receptionists has its own row (`ConversationRow`).
import { Link } from 'wouter';
import { type CallSummary, type Untrusted, untrustedAt } from '../api/operations';
import { rowProps } from '../app/rows';
import { CheckIcon, InfoIcon, PauseIcon } from '../components/icons';
import { UntrustedText } from '../components/UntrustedText';
import { channelName, missedWords, outcomeWords } from './plain';
import { duration, outcomeTone, whenInList } from './text';

/** The one mark over a list of calls. */
export const CALLS_MARK = 'In the caller’s own words';

export interface ListedCall {
  call: CallSummary;
  name?: Untrusted[string];
  about?: Untrusted[string];
}

/** Each call with who called and what about, from the list's `untrusted` part. */
export function withWords(calls: readonly CallSummary[], untrusted: Untrusted): ListedCall[] {
  return calls.map((call, i) => ({
    call,
    name: untrustedAt(untrusted, `calls[${i}].caller_name`),
    about: untrustedAt(untrusted, `calls[${i}].about`),
  }));
}

const OUTCOME_ICONS = { ok: CheckIcon, info: InfoIcon, warn: PauseIcon };

/** One call as Home and the call list show it: who, what about, then when, where and how it ended. */
export function CallRow({ row, now }: { row: ListedCall; now: Date }) {
  const { call, name, about } = row;
  const missed = missedWords(call.missed);
  const tone = missed ? 'warn' : outcomeTone(call.outcome);
  const Icon = OUTCOME_ICONS[tone];
  return (
    <li
      className="call-row"
      data-call={call.id}
      data-outcome={call.outcome.kind}
      {...(call.missed ? { 'data-missed': call.missed } : {})}
      {...rowProps()}
    >
      <Link href={`/calls/${encodeURIComponent(call.id)}`}>
        <strong className="call-who">
          {name?.text ? (
            <UntrustedText {...name} label="Caller" inline bare />
          ) : call.path === 'meeting' ? (
            'Meeting'
          ) : (
            'Unknown caller'
          )}
        </strong>
        <time dateTime={call.started_at}>{whenInList(call.started_at, now)}</time>
        {about?.text ? (
          <span className="call-about">
            <UntrustedText text={about.text} source="summary" label="About" inline bare />
          </span>
        ) : null}
        <span className="call-meta small muted">
          <span>{channelName(call)}</span>
          <span className={`badge ${tone}`}>
            <Icon />
            {missed || outcomeWords(call.outcome)}
          </span>
          <span className="duration">{duration(call.started_at, call.ended_at)}</span>
        </span>
      </Link>
    </li>
  );
}
