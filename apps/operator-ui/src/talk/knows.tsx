// Whether an assistant knows anything about the company before its first call (PANT-3518). With nothing stored the
// page says so plainly, above the call button, and asks what the company does (PANT-3524): the person says it or
// types it, and Save stores it as one public entry through knowledge.add, which waits for their approval here (D41,
// D110) and switches on answering from it. Only the count of entries is read; what they say is never drawn here.
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { Link } from 'wouter';
import { OperationError, type PendingApproval } from '../api/client';
import { ApproveHere } from '../app/ApproveHere';
import { useReceptionists } from '../app/receptionists';
import { useServices } from '../app/services';
import { isPersonal } from '../app/whom';
import { Button } from '../components/Button';
import { DictationButton, withWords } from '../components/DictationButton';
import { StatusLine } from '../components/StatusLine';
import { KNOWLEDGE_PATH } from '../screens/Knowledge';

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
  return `Stored. On the next call ${name} answers questions about the company.`;
}

/** The entry the spoken answer becomes: public, so callers may hear it, and answering from it switched on. */
export const WHAT_WE_DO_TITLE = 'What we do';
export const WHAT_WE_DO_MAX = 2000;
export function whatWeDoInput(slug: string, body: string) {
  return { slug, kind: 'info' as const, title: WHAT_WE_DO_TITLE, body, public: true, answering: true };
}

/** What the page offers when another assistant of this install knows the company already (PANT-3612). */
export const theirsLabel = (name: string): string => `Use what ${name} knows`;

export interface Knower {
  slug: string;
  name: string;
  /** How many facts callers may hear from it. */
  facts: number;
  /** Whether this assistant answers from those facts already. */
  uses: boolean;
}

/**
 * The other assistant with the most public facts, read only once this one is known to have none of its own. Undefined
 * while reading; null when nobody knows anything, or it cannot be read here.
 */
export function useKnower(slug: string, wanted: boolean, round = 0): Knower | null | undefined {
  const { client } = useServices();
  const { list } = useReceptionists();
  const [knower, setKnower] = useState<Knower | null | undefined>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: round only reads it again after a change
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    const one = async (other: { slug: string; name: string }): Promise<Knower | null> => {
      const result = await client.call('knowledge.facts.list', { slug: other.slug }).catch(() => null);
      if (result?.kind !== 'done') return null;
      const { facts, others, receptionists } = result.data;
      const heard = facts.filter(({ state, use }) => state === 'shared' && use === 'say').length + others.length;
      const reader = receptionists.find((found) => found.slug === slug);
      if (heard === 0 || !reader || reader.why_not !== null) return null;
      return { slug: other.slug, name: other.name, facts: heard, uses: reader.uses && reader.answering };
    };
    void Promise.all((list ?? []).filter((other) => other.slug !== slug).map(one)).then((found) => {
      if (!live) return;
      const some = found.filter((other) => other !== null);
      setKnower(some.sort((a, b) => Number(b.uses) - Number(a.uses) || b.facts - a.facts)[0] ?? null);
    });
    return () => {
      live = false;
    };
  }, [client, slug, wanted, list, round]);
  return knower;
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
        if (live && result.kind === 'done') setKnows(result.data.count > 0 ? 'something' : 'nothing');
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

/** One press gives this assistant the facts another one shares already; it waits for the person's approval here. */
export function TheirFacts({ slug, knower, onStored }: { slug: string; knower: Knower; onStored(): void }) {
  const { client } = useServices();
  const [saving, setSaving] = useState<Saving>({ kind: 'idle' });
  const take = async () => {
    setSaving({ kind: 'busy' });
    try {
      // `shared` names no new fact: the ones callers hear already, for this assistant too (knowledge.facts.share).
      const input = { slug: knower.slug, list: 'shared', others: [slug], answering: true };
      const result = await client.call('knowledge.facts.share', input);
      if (result.kind === 'pending_approval') setSaving({ kind: 'pending', approval: result.approval });
      else onStored();
    } catch (error) {
      setSaving({ kind: 'failed', message: error instanceof OperationError ? error.message : 'Not done; try again.' });
    }
  };
  if (saving.kind === 'pending') {
    return (
      <div className="pending-approval" data-approval={saving.approval.id}>
        <ApproveHere
          id={saving.approval.id}
          label={theirsLabel(knower.name)}
          onApproved={onStored}
          onRefused={() => setSaving({ kind: 'idle' })}
        />
      </div>
    );
  }
  return (
    <div className="knows-theirs">
      <Button disabled={saving.kind === 'busy'} onClick={() => void take()}>
        {theirsLabel(knower.name)}
      </Button>
      <p className="small muted">
        {knower.facts === 1 ? 'One fact' : `${knower.facts} facts`} callers may hear already. You approve it here.
      </p>
      {saving.kind === 'failed' ? <StatusLine tone="bad">{saving.message}</StatusLine> : null}
    </div>
  );
}

export function KnowsNothing(props: { slug: string; name: string; company?: string | undefined }) {
  const { list } = useReceptionists();
  const company = props.company || list?.find((one) => one.slug === props.slug)?.organisation;
  // A person is not asked what their company does (PANT-4260).
  return isPersonal(company ?? '') ? null : <AsksWhatWeDo {...props} />;
}

function AsksWhatWeDo({ slug, name, company }: { slug: string; name: string; company?: string | undefined }) {
  const { client } = useServices();
  const [knows, again] = useKnows(slug);
  const [round, setRound] = useState(0);
  const knower = useKnower(slug, knows === 'nothing', round);
  const [said, setSaid] = useState('');
  const [saving, setSaving] = useState<Saving>({ kind: 'idle' });
  const stored = () => {
    setSaving({ kind: 'stored' });
    again();
    setRound((n) => n + 1);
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
  if (knows !== 'nothing' || knower === undefined || knower?.uses) return null;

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
        <>
          {knower ? (
            <>
              <TheirFacts slug={slug} knower={knower} onStored={stored} />
              <p className="small muted">Or tell it yourself:</p>
            </>
          ) : null}
          <form className="knows-ask" onSubmit={save}>
            <label htmlFor={`knows-${slug}`}>{whatWeDoQuestion(company)}</label>
            <p className="small muted">
              Say it or type it in a few sentences. Callers may hear it, so leave out anything private. Nothing is
              stored until you save and approve it.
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
        </>
      )}
      <p className="small">
        Or tell it more: its website or a page about the company drafts what it may say, for you to check.{' '}
        <Link href={KNOWLEDGE_PATH}>Teach it from your website</Link>
      </p>
    </div>
  );
}
