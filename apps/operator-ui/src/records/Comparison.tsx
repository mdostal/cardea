import { useEffect, useState } from 'react';
import { type OperationOutput, type Untrusted, untrustedAt } from '../api/operations';
import { useServices } from '../app/services';
import { AtATerminal } from '../components/AtATerminal';
import { UntrustedText } from '../components/UntrustedText';

type Result = { data: OperationOutput<'calls.compare'>; untrusted: Untrusted };
const fields = [
  ['attendees', 'Attendees'],
  ['actions', 'Action items'],
  ['decisions', 'Decisions'],
  ['notes', 'Notes'],
  ['transcript', 'Transcript'],
] as const;

export function ComparisonPanel({ slug, id }: { slug: string; id: string }) {
  const { client } = useServices();
  const [result, setResult] = useState<Result>();
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const response = await client.call('calls.compare', { slug, id });
        if (!live || response.kind !== 'done') return;
        setResult(response);
        if (response.data.state === 'waiting') timer = setTimeout(load, 60000);
      } catch {
        // Older services and tokens without sensitive access have no comparison.
      }
    }
    void load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [client, slug, id]);
  if (!result || result.data.state === 'unavailable') return null;
  const { data, untrusted } = result;
  function field(path: string, label: string) {
    const value = untrustedAt(untrusted, path);
    return value?.text ? (
      <UntrustedText {...value} label={`${label}`} />
    ) : (
      <span>No {label.toLowerCase()} reported.</span>
    );
  }
  return (
    <section aria-label="Notes comparison">
      <h2>Cardea and Circleback</h2>
      {data.state === 'waiting' ? <p>Waiting for Circleback. Cardea checks for up to an hour.</p> : null}
      {data.state === 'no_match' ? <p>No matching Circleback recording was ready within an hour.</p> : null}
      {data.state === 'failed' ? (
        <>
          <p>
            Comparison failed. In Settings, check the notes source under Connections and the model under How it runs.
          </p>
          <AtATerminal command="cardea doctor" />
        </>
      ) : null}
      {data.state === 'compared' ? (
        <>
          <h3>What Cardea missed</h3>
          {field('missed', 'Omissions')}
          <h3>Matching action items</h3>
          {field('matches', 'Matches')}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%, 18rem),1fr))',
              gap: '1rem',
              overflowWrap: 'anywhere',
              whiteSpace: 'pre-wrap',
            }}
          >
            {(['cardea', 'circleback'] as const).map((source) => (
              <div key={source}>
                <h3>{source === 'cardea' ? 'Cardea' : 'Circleback'}</h3>
                <p>Duration in seconds {data[source]?.seconds}</p>
                {fields.map(([key, label]) => (
                  <div key={key}>
                    <h4>{label}</h4>
                    {field(`${source}.${key}`, label)}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </>
      ) : null}
    </section>
  );
}
