// Whom a receptionist answers for, in its own settings (PANT-4260): a company or Personal, changed at any time and in
// both directions. Callers hear it, so the change becomes a pending approval that a signed-in person decides here.
import { useState } from 'react';
import { OperationError, type PendingApproval } from '../api/client';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { ApproveHere } from './ApproveHere';
import { byOrganisation, useReceptionists } from './receptionists';
import { useServices } from './services';
import { isPersonal, personOf, WhomField } from './whom';

export function AnswersForSetting({ slug }: { slug: string }) {
  const { client } = useServices();
  const { list, reload } = useReceptionists();
  const [wanted, setWanted] = useState<string | null>(null);
  const [together, setTogether] = useState(true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [waits, setWaits] = useState<PendingApproval | null>(null);
  const one = list?.find((r) => r.slug === slug);
  if (!list || !one) return null;
  const others =
    (byOrganisation(list).find((co) => co.receptionists.some((r) => r.slug === slug))?.receptionists.length ?? 1) - 1;
  const done = () => {
    setWaits(null);
    setWanted(null);
    void reload();
  };
  const send = async () => {
    if (wanted === null) return;
    const person = personOf(wanted);
    setBusy(true);
    setProblem(null);
    try {
      const result = await client.call(
        'receptionist.answers_for',
        { slug, personal: person !== undefined, name: person ?? wanted.trim(), together: together && others > 0 },
        { confirm: async () => true },
      );
      if (result.kind === 'pending_approval') setWaits(result.approval);
      else done();
    } catch (error) {
      setProblem(error instanceof OperationError ? error.message : 'Not saved. Try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card settings-group" aria-label="Who it answers for">
      <h2>Who it answers for</h2>
      {wanted === null ? (
        <>
          <p>
            <strong>{one.organisation || 'No company name'}</strong>
          </p>
          <p className="small muted">
            {isPersonal(one.organisation)
              ? 'It speaks for a person, not for a company.'
              : 'Callers hear this name. It can also answer for you personally.'}
          </p>
          <div className="actions">
            <Button variant="secondary" onClick={() => setWanted(one.organisation)}>
              Change
            </Button>
          </div>
        </>
      ) : waits ? (
        <div className="pending-approval" data-approval={waits.id}>
          <StatusLine tone="warn">This waits for your approval. Nothing changed yet.</StatusLine>
          <ApproveHere id={waits.id} onApproved={done} onRefused={() => setWaits(null)} />
        </div>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <WhomField value={wanted} onChange={setWanted} legend="It answers for" disabled={busy} />
          {others > 0 ? (
            <label className="choice">
              <input type="checkbox" checked={together} onChange={(event) => setTogether(event.target.checked)} />
              <span>
                Also the {others === 1 ? 'other receptionist' : `${others} other receptionists`} of{' '}
                {one.organisation || 'the same company'}
              </span>
            </label>
          ) : null}
          <p className="small muted">
            Its knowledge, contacts, calls and the lines you wrote stay as they are. You can change it back at any time.
          </p>
          {problem ? <StatusLine tone="bad">{problem}</StatusLine> : null}
          <div className="actions">
            <Button type="submit" disabled={busy || wanted.trim() === '' || wanted.trim() === one.organisation}>
              Save
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => setWanted(null)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
