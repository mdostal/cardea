// Said on a page that is in use while a newer version of the app is ready (PANT-3554).
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { useNewVersion } from './service-worker';

export function NewVersion() {
  if (!useNewVersion()) return null;
  return (
    <div className="card new-version">
      <StatusLine tone="ok">Cardea was updated. Load this page again to see the new version.</StatusLine>
      <Button variant="secondary" onClick={() => window.location.reload()}>
        Load it now
      </Button>
    </div>
  );
}
