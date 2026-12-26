// Whether an assistant knows anything about the company before its first call (PANT-3518). With nothing stored the
// page says so plainly, above the call button, and asks what the company does (PANT-3524): the person says it or
// types it, and Save stores it as one public entry through knowledge.add, which waits for their approval here (D41,
// D110) and switches on answering from it. Only the count of entries is read; what they say is never drawn here.
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { OperationError, type PendingApproval } from '../api/client';
import { ApproveHere } from '../app/ApproveHere';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { DictationButton, withWords } from '../components/DictationButton';
import { StatusLine } from '../components/StatusLine';

/** What the page says when the assistant has been told nothing. */
export function knowsNothingLine(name: string, company?: string): string {
  return `${name} cannot answer about ${company?.trim() || 'your company'} yet: nobody has told it what you do.`;
}

/** The question over the box. */
export function whatWeDoQuestion(company?: string): string {
  return `What does ${company?.trim() || 'your company'} do?`;
}

/** What the page says once the words are stored. */
export function knowsNowLine(name: string): string {
  return `Stored. On the next call ${name} answers questions about the company from what you said.`;
}

/** The website or a text about the company drafts entries for the person to check (docs/knowledge.md). */
export const knowledgeCommand = (slug: string) => `cardea knowledge draft ${slug} --from https://www.example.com/`;

/** The entry the spoken answer becomes: public, so callers may hear it, and answering from it switched on. */
export const WHAT_WE_DO_TITLE = 'What we do';
export const WHAT_WE_DO_MAX = 2000;
export function whatWeDoInput(slug: string, body: string) {
  return { slug, kind: 'info' as const, title: WHAT_WE_DO_TITLE, body, public: true, answering: true };
}

export type Knows = 'unknown' | 'nothing' | 'something';

export function useKnows(slug: string): [Knows, () => void] {
  const { client } = useServices();
  const [knows, setKnows] = useState<Knows>('unknown');
  const [asked, setAsked] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked only re-reads the list after a change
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
  }, [client, slug, asked]);
  const again = useCallback(() => setAsked((n) => n + 1), []);
  return [knows, again];
}

type Saving =
  | { kind: 'idle' }
  | { kind: 'busy' }
  | { kind: 'pending'; approval: PendingApproval }
  | { kind: 'stored' }
  | { kind: 'failed'; message: string };

export function KnowsNothing({ slug, name, company }: { slug: string; name: string; company?: string | undefined }) {
  const { client } = useServices();
  const [knows, again] = useKnows(slug);
  const [said, setSaid] = useState('');
  const [saving, setSaving] = useState<Saving>({ kind: 'idle' });
  const stored = () => {
    setSaving({ kind: 'stored' });
    again();
  };

  if (saving.kind === 'stored') {
    return (
      <div className="call-knows" data-knows="stored">
        <StatusLine tone="ok" still>
          {knowsNowLine(name)}
        </StatusLine>
      </div>
    );
  }
  if (knows !== 'nothing') return null;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const body = said.trim();
    if (!body) return;
    setSaving({ kind: 'busy' });
    try {
      const result = await client.call('knowledge.add', whatWeDoInput(slug, body));
      if (result.kind === 'pending_approval') setSaving({ kind: 'pending', approval: result.approval });
      else stored();
    } catch (error) {
      setSaving({
        kind: 'failed',
        message: error instanceof OperationError ? error.message : 'Not stored; try again.',
      });
    }
  };

  return (
    <div className="call-knows" data-knows="nothing">
      <StatusLine tone="warn" still>
        {knowsNothingLine(name, company)}
      </StatusLine>
      {saving.kind === 'pending' ? (
        <div className="pending-approval" data-approval={saving.approval.id}>
          <ApproveHere
            id={saving.approval.id}
            label="what you said"
            onApproved={stored}
            onRefused={() => setSaving({ kind: 'idle' })}
          />
        </div>
      ) : (
        <form className="knows-ask" onSubmit={save}>
          <label htmlFor={`knows-${slug}`}>{whatWeDoQuestion(company)}</label>
          <p className="small muted">
            Say it or type it in a few sentences. Callers may hear it, so leave out anything private. Nothing is stored
            until you save and approve it.
          </p>
          <textarea
            id={`knows-${slug}`}
            rows={3}
            maxLength={WHAT_WE_DO_MAX}
            value={said}
            onChange={(event) => setSaid(event.target.value)}
          />
          <div className="knows-actions">
            <DictationButton
              slug={slug}
              disabled={saving.kind === 'busy'}
              onWords={(heard) => setSaid((now) => withWords(now, heard).slice(0, WHAT_WE_DO_MAX))}
            />
            <Button type="submit" disabled={!said.trim() || saving.kind === 'busy'}>
              Save
            </Button>
          </div>
          {saving.kind === 'failed' ? (
            <StatusLine tone="bad" still>
              {saving.message}
            </StatusLine>
          ) : null}
        </form>
      )}
      <p className="small">
        Or tell it more: its website or a page about the company drafts what it may say, for you to check. At a
        terminal: <code>{knowledgeCommand(slug)}</code>
      </p>
    </div>
  );
}
