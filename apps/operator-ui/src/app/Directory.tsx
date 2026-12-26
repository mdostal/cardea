import { createContext, useContext, useState } from 'react';
import { Link } from 'wouter';
import { Button } from '../components/Button';
import { ConfirmButton } from '../components/ConfirmButton';
import { StatusLine } from '../components/StatusLine';
import { useSelection, useServices } from './services';
import { useMenu } from './useMenu';

export interface Desk {
  slug: string;
  brand: string;
  name: string;
  label: string;
}
export const Directory = createContext<{ list: Desk[] | null; refresh(): void; failed: boolean }>({
  list: null,
  refresh: () => {},
  failed: false,
});

export function useDeskName() {
  const { list } = useContext(Directory);
  return (slug: string) => list?.find((d) => d.slug === slug)?.name ?? slug;
}

export function Rename({ desk }: { desk: Desk }) {
  const { client } = useServices();
  const { refresh } = useContext(Directory);
  const [draft, edit] = useState<string | null>(null);
  const [error, failed] = useState(false);
  if (draft === null)
    return (
      <Button variant="secondary" onClick={() => edit(desk.label)}>
        Rename receptionist
      </Button>
    );
  return (
    <div className="stack">
      <label>
        Receptionist name
        <input
          className="field"
          maxLength={60}
          value={draft}
          placeholder={desk.name}
          onChange={(e) => edit(e.target.value)}
        />
      </label>
      <p className="small">Only operators see this name. Leave it blank to use the default.</p>
      {error && <StatusLine tone="warn">Could not save the name. Try again.</StatusLine>}
      <div className="actions">
        <ConfirmButton
          label="Save name"
          run={async (confirm) => {
            try {
              const result = await client.call('receptionist.rename', { slug: desk.slug, name: draft }, { confirm });
              if (result.kind !== 'done') return;
              refresh();
              edit(null);
              failed(false);
            } catch {
              failed(true);
            }
          }}
        />
        <Button
          variant="secondary"
          onClick={() => {
            edit(null);
            failed(false);
          }}
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}

export function Switcher() {
  const { slug, select } = useSelection();
  const { list, failed } = useContext(Directory);
  const menu = useMenu();
  if (failed) return <StatusLine tone="warn">Receptionists unavailable</StatusLine>;
  const current = list?.find((d) => d.slug === slug) ?? list?.[0];
  if (!current || !list) return null;
  const groups = new Map<string, Desk[]>();
  for (const desk of list) {
    const rows = groups.get(desk.brand) ?? [];
    rows.push(desk);
    groups.set(desk.brand, rows);
  }
  return (
    <details className="account desks" ref={menu}>
      <summary className="shell-who">
        <small>{current.brand}</small>
        <span>{current.name}</span>
      </summary>
      <div className="desk-menu card stack">
        {Array.from(groups, ([brand, rows]) => (
          <section key={brand}>
            {groups.size > 1 && <strong>{brand}</strong>}
            {rows.map((d) => (
              <button
                type="button"
                key={d.slug}
                data-slug={d.slug}
                aria-pressed={current.slug === d.slug}
                onClick={() => {
                  select(d.slug);
                  menu.current?.removeAttribute('open');
                  menu.current?.querySelector('summary')?.focus();
                }}
              >
                {d.name}
              </button>
            ))}
          </section>
        ))}
        <Rename key={`${current.slug}:${current.label}`} desk={current} />
        <Link href={`/settings/setup/${encodeURIComponent(current.slug)}`}>Add another receptionist</Link>
        <p className="small">
          Receptionists on this install can share public knowledge. Use a separate install for a company that must stay
          apart.
        </p>
      </div>
    </details>
  );
}
