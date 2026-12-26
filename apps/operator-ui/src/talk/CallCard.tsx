// An assistant as somebody you call (PANT-3518): its name, its look, what it does and a large "Call Emily" that
// starts a voice conversation right there. The live view under it says who is speaking, shows the transcript and
// has End. Typing is a small link. When voice cannot run, the button says what is missing and leads to it.
//
// Before the first call the card asks whether the assistant has been told anything; with nothing stored it says
// plainly that it cannot answer about the company yet, above the call button. Only the count of entries is read.
import { useEffect, useState } from 'react';
import { useServices } from '../app/services';
import { StatusLine } from '../components/StatusLine';
import { TalkWith } from '../screens/Talk';

/** What the card says when the assistant has been told nothing (PANT-3518). */
export function knowsNothingLine(name: string, company?: string): string {
  return `${name} cannot answer about ${company?.trim() || 'your company'} yet: nobody has told it what you do.`;
}

/** The website or a text about the company drafts entries for the person to check (docs/knowledge.md). */
export const knowledgeCommand = (slug: string) => `cardea knowledge draft ${slug} --from https://www.example.com/`;

type Knows = 'unknown' | 'nothing' | 'something';

function useKnows(slug: string): Knows {
  const { client } = useServices();
  const [knows, setKnows] = useState<Knows>('unknown');
  useEffect(() => {
    let live = true;
    setKnows('unknown');
    client.call('knowledge.list', { slug }).then(
      (result) => {
        if (live && result.kind === 'done') setKnows(result.data.entries.length > 0 ? 'something' : 'nothing');
      },
      () => {
        // Not readable here: the card says nothing about what it knows rather than guess.
      },
    );
    return () => {
      live = false;
    };
  }, [client, slug]);
  return knows;
}

export interface CallCardProps {
  /** The receptionist the call goes to. */
  slug: string;
  /** The assistant's name, as somebody wrote it. */
  name: string;
  /** What it does, in a few words. */
  does?: string | undefined;
  /** The company's name, for the line that says what it does not know yet. */
  company?: string | undefined;
}

export function CallCard({ slug, name, does, company }: CallCardProps) {
  const knows = useKnows(slug);
  const title = `call-${slug}`;
  return (
    <article className="call-card card" aria-labelledby={title} data-slug={slug}>
      <h3 id={title}>{name}</h3>
      {does ? <p className="call-does">{does}</p> : null}
      {knows === 'nothing' ? (
        <div className="call-knows" data-knows="nothing">
          <StatusLine tone="warn" still>
            {knowsNothingLine(name, company)}
          </StatusLine>
          <p className="small">
            Tell it first: its website or a page about the company drafts what it may say, for you to check. At a
            terminal: <code>{knowledgeCommand(slug)}</code>
          </p>
        </div>
      ) : null}
      <TalkWith key={slug} slug={slug} name={name} embedded />
    </article>
  );
}
