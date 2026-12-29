// A conversation going on now, on top of the list (PANT-3886), in the columns of a finished one so that it can become
// it: who and how they came in, the last thing they said, who holds it, and a running clock. For a moment after its end
// it says so, until the finished row is there. Every word of the caller is outside text and drawn as text.
import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { HandledBy } from '../app/Face';
import type { LiveConversation } from '../app/live-now';
import { rowProps } from '../app/rows';
import { EndedIcon } from '../components/icons';
import { UntrustedText } from '../components/UntrustedText';
import { channelText, clock } from '../live/text';
import { livePath } from '../notify/CallAlerts';

function Who({ one }: { one: LiveConversation }) {
  if (one.caller?.text) return <UntrustedText {...one.caller} label="Caller" inline bare />;
  if (one.listedAs?.text)
    return (
      <>
        Listed as <UntrustedText {...one.listedAs} label="Listed as" inline bare />
      </>
    );
  return 'Unknown caller';
}

export function LiveRow({ one, now, by }: { one: LiveConversation; now(): Date; by: boolean }) {
  const over = one.endedAt !== undefined;
  const [, tick] = useState(0);
  useEffect(() => {
    if (over) return;
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [over]);
  const state = over ? 'Just ended' : one.waiting ? 'Asks for you' : one.taken ? 'Taken over' : 'Live';
  return (
    <li
      className="convo live-row"
      data-live={one.id}
      data-by={one.receptionist}
      data-over={over || undefined}
      {...rowProps()}
    >
      <Link href={livePath(one.receptionist, one.id)}>
        <span className="sr-only">Open the live panel: </span>
        <span className="convo-who">
          <strong className="convo-name">
            <Who one={one} />
          </strong>
          {one.channel ? <span className="small muted convo-number">{channelText(one.channel)}</span> : null}
        </span>
        <span className="convo-about">
          {one.said ? <UntrustedText {...one.said} label="Said last" inline bare /> : null}
        </span>
        {by ? <HandledBy slug={one.receptionist} /> : null}
        <span className={`convo-end ${over ? 'plain' : one.waiting ? 'warn' : 'live-state'}`}>
          {over ? <EndedIcon /> : <span className="dot" aria-hidden="true" />}
          {state}
        </span>
        <span className="convo-time small muted">
          <span>Now </span>
          <span>{one.startedAt === null ? '' : clock((one.endedAt ?? now().getTime()) - one.startedAt)}</span>
        </span>
      </Link>
    </li>
  );
}
