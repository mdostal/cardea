// Whether an assistant knows anything about the company before its first call (PANT-3518). With nothing stored the
// page says so plainly, above the call button, and how to tell it. Only the count of entries is read; what they say
// is never drawn here.
import { useEffect, useState } from 'react';
import { useServices } from '../app/services';
import { StatusLine } from '../components/StatusLine';

/** What the page says when the assistant has been told nothing. */
export function knowsNothingLine(name: string, company?: string): string {
  return `${name} cannot answer about ${company?.trim() || 'your company'} yet: nobody has told it what you do.`;
}

/** The website or a text about the company drafts entries for the person to check (docs/knowledge.md). */
export const knowledgeCommand = (slug: string) => `cardea knowledge draft ${slug} --from https://www.example.com/`;

export type Knows = 'unknown' | 'nothing' | 'something';

export function useKnows(slug: string): Knows {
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
        // Not readable here: nothing is said about what it knows rather than guess.
      },
    );
    return () => {
      live = false;
    };
  }, [client, slug]);
  return knows;
}

export function KnowsNothing({ slug, name, company }: { slug: string; name: string; company?: string | undefined }) {
  const knows = useKnows(slug);
  if (knows !== 'nothing') return null;
  return (
    <div className="call-knows" data-knows="nothing">
      <StatusLine tone="warn" still>
        {knowsNothingLine(name, company)}
      </StatusLine>
      <p className="small">
        Tell it first: its website or a page about the company drafts what it may say, for you to check. At a terminal:{' '}
        <code>{knowledgeCommand(slug)}</code>
      </p>
    </div>
  );
}
