// The notice shown when any operation answered 202 `pending_approval` (D41): nothing changed yet, the change waits
// for the person. It links to the approvals screen, where it is decided.
import { Link } from 'wouter';
import { Button } from '../components/Button';
import { InfoIcon } from '../components/icons';
import { APPROVALS_PATH, useApprovals } from './approvals';

export function PendingNotice() {
  const { notices, dismiss } = useApprovals();
  if (notices.length === 0) return null;
  return (
    <div className="pending-notices">
      {notices.map((notice) => (
        <div key={notice.id} className="status info pending-notice" role="status" data-approval-id={notice.id}>
          <InfoIcon />
          <span>
            A change waits for your approval{notice.summary ? `: ${notice.summary.replace(/\.$/, '')}` : null}. Nothing
            has changed yet. <Link href={APPROVALS_PATH}>See approvals</Link>
          </span>
          <Button variant="secondary" onClick={() => dismiss(notice.id)}>
            Dismiss
          </Button>
        </div>
      ))}
    </div>
  );
}
