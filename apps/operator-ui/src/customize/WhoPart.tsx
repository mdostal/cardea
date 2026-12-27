// Who answers (PANT-3532, PANT-3614): Customize only says who does this role, in one line, and leads to the
// Assistants page, where who does a role and the weekly turns are set. Nothing about who answers is set here. The
// copy with another voice stays: it makes a new assistant and puts it on no role.
//
// Assistant names are operator text: drawn as text only.
import { Link } from 'wouter';
import type { RolePairing } from '../api/operations';
import { Button } from '../components/Button';
import type { AssistantRow } from '../screens/Characters';
import { rolesPath, whoDoes, whoNames } from '../screens/who-answers';
import { Fold } from './Fold';

export function WhoPart({
  assistants,
  role,
  roleName,
  canCopy,
  onCopy,
}: {
  assistants: AssistantRow[];
  /** The role this page came from. */
  role: RolePairing;
  /** What the operator calls that role's receptionist. */
  roleName: string;
  canCopy: boolean;
  onCopy(): void;
}) {
  const nameOf = (slug: string) => assistants.find((one) => one.slug === slug)?.name?.text || slug;
  const who = whoDoes(role, nameOf);
  const now = whoNames(role, nameOf);
  return (
    <Fold part="who" title="Who answers" now={now}>
      <section className="custom-part" aria-labelledby="who-title">
        <header>
          <h2 id="who-title">Who answers</h2>
          <p data-who-line>
            For {roleName}, {who}. <Link href={rolesPath(role.role)}>Change who answers under Assistants</Link>
          </p>
        </header>
        <div className="row">
          <Button variant="secondary" disabled={!canCopy} onClick={onCopy}>
            Make a copy with another voice
          </Button>
        </div>
      </section>
    </Fold>
  );
}
