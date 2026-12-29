// The receptionists of this install by the name the operator calls each (PANT-3519), read once and shared: the menu
// at the top, Home, Conversations, approvals and every picker show the same name. Names are operator text for the
// operator only. The setup helper holds the setup talk (PANT-3461) and is never one to choose.
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'wouter';
import { untrustedAt } from '../api/operations';
import { SETUP_HELPER } from '../setup/setup-helper';
import { useServices } from './services';

export interface Receptionist {
  slug: string;
  name: string;
  /** True when the operator gave the name; false for the usual one, who answers and what it does. */
  named: boolean;
  /** The business it answers for; empty when the install did not say. */
  organisation: string;
  /** What it works as, by the id of its role template; null when the server did not say. */
  job: string | null;
  /** True when it works for the team only. */
  inside: boolean;
  /** Who answers by default; `picture` when its face has a still picture to draw. */
  assistant: { id: string; name: string; picture: boolean } | null;
}

export interface Organisation {
  key: string;
  name: string;
  receptionists: readonly Receptionist[];
}

export interface Receptionists {
  /** Null until the first answer arrives. */
  list: readonly Receptionist[] | null;
  /** The screen the operator was on when the list was read. */
  readAt: string | null;
  failed: boolean;
  /** True outside the provider, where no list is ever read (a screen drawn on its own). */
  outside?: boolean;
  /** The name shown for a short name; the short name itself when it is not known here. */
  nameOf(slug: string): string;
  reload(): Promise<void>;
}

const NONE: Receptionists = {
  list: null,
  readAt: null,
  failed: false,
  outside: true,
  nameOf: (slug) => slug,
  reload: async () => {},
};

const ReceptionistsContext = createContext<Receptionists>(NONE);

/** Outside the provider (a screen drawn on its own), short names stand in for names. */
export const useReceptionists = (): Receptionists => useContext(ReceptionistsContext);

/** The name shown for a short name, everywhere the app lists receptionists. */
export const useNameOf = (): ((slug: string) => string) => useReceptionists().nameOf;

/** Receptionists of one business together, in the order given; capitals and spacing do not make it another business. */
export function byOrganisation(list: readonly Receptionist[]): Organisation[] {
  const groups = new Map<string, { key: string; name: string; receptionists: Receptionist[] }>();
  for (const one of list) {
    const name = one.organisation.trim().replace(/\s+/g, ' ');
    const key = name.toLowerCase();
    const group = groups.get(key) ?? { key, name, receptionists: [] };
    group.receptionists.push(one);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** The setup screens, where a receptionist can be made: leaving them reads the list again. */
const makes = (location: string) => /^\/(settings\/setup|start)(\/|$)/.test(location);

export function ReceptionistsProvider({ children }: { children: ReactNode }) {
  const { client } = useServices();
  const [read, setRead] = useState<{ all: readonly Receptionist[]; at: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const [location] = useLocation();
  const here = useRef(location);
  here.current = location;
  const ticket = useRef(0);

  const reload = useCallback(async () => {
    ticket.current += 1;
    const mine = ticket.current;
    const at = here.current;
    try {
      const result = await client.call('receptionist.list', {});
      if (mine !== ticket.current || result.kind !== 'done') return;
      const all = result.data.receptionists.map((one, index) => ({
        slug: one.slug,
        name: untrustedAt(result.untrusted, `receptionists[${index}].name`)?.text || one.slug,
        named: one.named === true,
        organisation: untrustedAt(result.untrusted, `receptionists[${index}].brand`)?.text ?? '',
        job: one.job ?? null,
        inside: one.audience === 'inside',
        assistant: one.assistant
          ? {
              id: one.assistant.id,
              name: untrustedAt(result.untrusted, `receptionists[${index}].assistant.name`)?.text ?? '',
              picture: one.assistant.picture,
            }
          : null,
      }));
      setRead({ all, at });
      setFailed(false);
    } catch {
      if (mine === ticket.current) setFailed(true);
    }
  }, [client]);

  useEffect(() => {
    void reload();
    return () => {
      ticket.current += 1;
    };
  }, [reload]);

  // A new install has no receptionist yet (PANT-3320): until the first one was made, a list read on another screen is
  // old and is read again. After that it is read again whenever the operator leaves a screen that makes one.
  const old = read !== null && read.at !== location && !read.all.some((one) => one.slug !== SETUP_HELPER);
  const before = useRef(location);
  useEffect(() => {
    const from = before.current;
    before.current = location;
    if (old || (makes(from) && !makes(location))) void reload();
  }, [location, old, reload]);

  const value = useMemo<Receptionists>(() => {
    const names = new Map(read?.all.map((one) => [one.slug, one.name]));
    return {
      list: read?.all.filter((one) => one.slug !== SETUP_HELPER) ?? null,
      readAt: read?.at ?? null,
      failed: failed && read === null,
      nameOf: (slug) => names.get(slug) ?? slug,
      reload,
    };
  }, [read, failed, reload]);
  return <ReceptionistsContext.Provider value={value}>{children}</ReceptionistsContext.Provider>;
}
