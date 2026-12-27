// The way a conversation travels, drawn from what this receptionist is connected to (PANT-3612): who reaches it, what
// carries the line, what Cardea keeps, and what each outside service is given. Names come from the settings; a piece
// nobody chose yet says so and leads to where it is chosen.
import { Link } from 'wouter';
import type { SettingsView } from '../api/operations';
import { PHONE_PATH, reconfigurePath } from './Settings';

type Row = SettingsView['adapters'][number];

const SERVICES = [
  { capability: 'stt', does: 'Listens', gets: 'Gets the sound of the conversation.' },
  { capability: 'llm', does: 'Thinks', gets: 'Gets the words said, and the public knowledge an answer needs.' },
  { capability: 'tts', does: 'Speaks', gets: 'Gets the words to say.' },
  { capability: 'booking', does: 'Books', gets: 'Gets the name, email and time of a booking.' },
] as const;

export function HowItFits({ adapters }: { adapters: readonly Row[] }) {
  const chosen = (capability: string) => adapters.find((row) => row.capability === capability);
  const nameOf = (row: Row | undefined) => (row?.adapter ? (row.adapter_label ?? row.adapter) : null);
  const line = nameOf(chosen('channel'));
  return (
    <section className="card fits" aria-labelledby="fits-title">
      <h2 id="fits-title">How it fits together</h2>
      <ol className="fits-way">
        <li>
          <strong>Someone calls or joins</strong>
          <span className="small muted">By phone, or in a meeting.</span>
        </li>
        <li>
          <strong>{line ?? 'Phone line'}</strong>
          <span className="small muted">
            {line ? 'Carries the call to Cardea.' : <Link href={PHONE_PATH}>Not connected yet</Link>}
          </span>
        </li>
        <li className="fits-home">
          <strong>Cardea, on your machine</strong>
          <span className="small">
            Your rules, notes, recordings, people and keys are kept here. Nothing is booked past your rules.
          </span>
        </li>
      </ol>
      <h3>What it asks for help</h3>
      <ul className="fits-help">
        {SERVICES.filter(({ capability }) => chosen(capability)).map(({ capability, does, gets }) => {
          const name = nameOf(chosen(capability));
          return (
            <li key={capability}>
              <span className="small muted">{does}</span>
              <strong>{name ?? <Link href={reconfigurePath(capability)}>Not chosen yet</Link>}</strong>
              <span className="small muted">{gets}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
