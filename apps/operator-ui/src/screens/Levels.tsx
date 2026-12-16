// Contact levels screen (D55, D58, D68): basic lists of people waiting at each knowledge level,
// showing their level and why. No pipeline views, reports or funnels.
// All outside text (person name, reason) is rendered through `UntrustedText` as text, never HTML.
import { useCallback, useEffect, useState } from 'react';
import { type ContactLevelsListOutput, type Untrusted, untrustedAt } from '../api/operations';
import { useSelection, useServices } from '../app/services';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { StatusLine } from '../components/StatusLine';
import { UntrustedText } from '../components/UntrustedText';

interface LoadedLevels {
  data: ContactLevelsListOutput;
  untrusted: Untrusted;
}

export function Levels() {
  const { client } = useServices();
  const { slug } = useSelection();
  const [selectedLevel, setSelectedLevel] = useState<string>('all');
  const [loaded, setLoaded] = useState<LoadedLevels | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!slug) return;
    setBusy(true);
    setError(null);
    try {
      const res = await client.call('contacts.levels.list', {
        slug,
        ...(selectedLevel !== 'all' ? { level: selectedLevel } : {}),
      });
      if (res.kind !== 'done') {
        setError('Could not load contact levels.');
        return;
      }
      setLoaded({ data: res.data, untrusted: res.untrusted });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load contact levels.');
    } finally {
      setBusy(false);
    }
  }, [client, slug, selectedLevel]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!slug) {
    return (
      <section className="stack">
        <h1>Levels</h1>
        <EmptyState title="No receptionist selected" detail="Choose a receptionist in the top bar." />
      </section>
    );
  }

  const levels = loaded?.data.levels ?? [];
  const contacts = loaded?.data.contacts ?? [];

  return (
    <section className="stack">
      <div className="row spread">
        <h1>Levels</h1>
        <Button variant="secondary" disabled={busy} onClick={() => void load()}>
          Refresh
        </Button>
      </div>
      <p className="muted small">People waiting at each knowledge level, and why.</p>

      {error ? <StatusLine tone="warn">{error}</StatusLine> : null}

      <div className="row wrap" role="tablist" aria-label="Knowledge levels">
        <Button
          variant={selectedLevel === 'all' ? 'primary' : 'secondary'}
          role="tab"
          aria-selected={selectedLevel === 'all'}
          onClick={() => setSelectedLevel('all')}
        >
          All ({levels.reduce((sum, l) => sum + l.count, 0)})
        </Button>
        {levels.map((level) => (
          <Button
            key={level.id}
            variant={selectedLevel === level.id ? 'primary' : 'secondary'}
            role="tab"
            aria-selected={selectedLevel === level.id}
            onClick={() => setSelectedLevel(level.id)}
          >
            {level.name} ({level.count})
          </Button>
        ))}
      </div>

      {!busy && contacts.length === 0 ? (
        <EmptyState
          title="No people waiting at this level"
          detail="People handed over for screening or assigned a knowledge level appear here."
        />
      ) : null}

      {contacts.length > 0 ? (
        <ul className="stack" aria-label="Contacts by level">
          {contacts.map((contact, idx) => {
            const nameEntry = untrustedAt(loaded?.untrusted ?? {}, `contacts[${idx}].person_name`);
            const reasonEntry = untrustedAt(loaded?.untrusted ?? {}, `contacts[${idx}].reason`);
            const levelMeta = levels.find((l) => l.id === contact.level);
            return (
              <li key={contact.contact_key} className="card stack">
                <div className="row spread">
                  <strong>
                    {nameEntry && nameEntry.text !== '' ? (
                      <UntrustedText
                        text={nameEntry.text}
                        source={nameEntry.source}
                        truncated={nameEntry.truncated}
                        inline
                      />
                    ) : (
                      <span>{contact.contact_key}</span>
                    )}
                  </strong>
                  <span className="badge">{levelMeta?.name ?? contact.level}</span>
                </div>
                <div className="small muted">
                  <span>{contact.contact_key}</span>
                  {contact.handover_source ? <span> · from {contact.handover_source}</span> : null}
                  {contact.handover_status ? <span> · {contact.handover_status.replace('_', ' ')}</span> : null}
                </div>
                {reasonEntry ? (
                  <p className="small">
                    <UntrustedText
                      text={reasonEntry.text}
                      source={reasonEntry.source}
                      truncated={reasonEntry.truncated}
                    />
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
