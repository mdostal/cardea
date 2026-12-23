// The follow-up packet of one meeting (PANT-2767), under its details: the people its review found, best
// fit to the operator's segments first, with what each offers or needs, where they said it, and one
// suggested line. Names, quotes and lines come from what people said, so each is shown as marked text,
// never as markup, a link or an instruction. The line is a draft for the outreach product (D55): this
// screen has no way to send it, and approving a person stays with the contact review (D99).
import { useEffect, useState } from 'react';
import type { FollowUpPerson, Untrusted } from '../api/operations';
import { untrustedAt } from '../api/operations';
import { useServices } from '../app/services';
import { StatusLine } from '../components/StatusLine';
import { UntrustedText } from '../components/UntrustedText';
import { refusal } from './text';

export const FOLLOW_UP_NAME_LABEL = 'Name, as the meeting gave it, untrusted data';
export const FOLLOW_UP_QUOTE_LABEL = 'What they said, untrusted data';
export const FOLLOW_UP_DRAFT_LABEL = 'Suggested follow-up, a draft for outreach, not sent, untrusted data';

const WHERE = { chat: 'in the chat', transcript: 'on the call' } as const;
const STATE = { draft: 'not reviewed yet', approved: 'approved', rejected: 'rejected' } as const;

interface Packet {
  people: FollowUpPerson[];
  untrusted: Untrusted;
}

function Said({ label, at, untrusted, where }: { label: string; at: string; untrusted: Untrusted; where: string }) {
  const quote = untrustedAt(untrusted, at);
  if (!quote) return null;
  return (
    <p className="small">
      {label} ({where}):{' '}
      <UntrustedText
        inline
        text={quote.text}
        source="party"
        truncated={quote.truncated}
        label={FOLLOW_UP_QUOTE_LABEL}
      />
    </p>
  );
}

export function MeetingFollowUp({ slug, id }: { slug: string; id: string }) {
  const { client } = useServices();
  const [packet, setPacket] = useState<Packet | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const result = await client.call('meetings.followup.show', { slug, id });
        if (live && result.kind === 'done') setPacket({ people: result.data.people, untrusted: result.untrusted });
      } catch (error) {
        if (live) setProblem(refusal(error, 'The follow-up packet is not available now.'));
      }
    })();
    return () => {
      live = false;
    };
  }, [client, slug, id]);

  if (problem) return <StatusLine tone="warn">{problem}</StatusLine>;
  if (!packet || packet.people.length === 0) return null;
  const { people, untrusted } = packet;
  return (
    <section className="meeting-followup" aria-label="Follow-up packet">
      <p className="small">
        Follow-up packet, {people.length === 1 ? '1 person' : `${people.length} people`}, best fit to your segments
        first. The suggested lines are drafts for your outreach tool; Cardea never sends them.
      </p>
      <ol className="meeting-followup-list">
        {people.map((person, i) => {
          const at = `people[${i}]`;
          const name = untrustedAt(untrusted, `${at}.name`);
          const draft = untrustedAt(untrusted, `${at}.draft`);
          return (
            <li key={person.contact} data-rank={person.rank}>
              <p className="small">
                {person.rank}.{' '}
                {name ? (
                  <UntrustedText
                    inline
                    text={name.text}
                    source="party"
                    truncated={name.truncated}
                    label={FOLLOW_UP_NAME_LABEL}
                  />
                ) : null}{' '}
                <span className="muted">· {STATE[person.state]}</span>
              </p>
              {person.segments.length > 0 ? (
                <ul className="small" aria-label="Fits your segments">
                  {person.segments.map((segment, j) => {
                    const text = untrustedAt(untrusted, `${at}.segments[${j}].text`);
                    return (
                      <li key={segment.number}>
                        Segment {segment.number}
                        {text ? (
                          <>
                            : <UntrustedText inline text={text.text} source="operator" truncated={text.truncated} />
                          </>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="small muted">Fits none of your segments.</p>
              )}
              {person.offer ? (
                <Said label="Offers" at={`${at}.offer.text`} untrusted={untrusted} where={WHERE[person.offer.source]} />
              ) : null}
              {person.need ? (
                <Said label="Needs" at={`${at}.need.text`} untrusted={untrusted} where={WHERE[person.need.source]} />
              ) : null}
              {draft ? (
                <UntrustedText
                  text={draft.text}
                  source="summary"
                  truncated={draft.truncated}
                  label={FOLLOW_UP_DRAFT_LABEL}
                />
              ) : (
                <p className="small muted">No suggested line.</p>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
