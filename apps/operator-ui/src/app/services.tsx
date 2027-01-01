// What every screen reaches through context: the operations client, the session, the event-stream
// opener and the selected receptionist. Tests pass fakes for all of them (`test/support/render.tsx`).
import { createContext, type ReactNode, useContext } from 'react';
import type { OperationsClient } from '../api/client';
import type { Door } from '../api/door';
import type { EventStreamHandle, EventStreamOptions } from '../api/events';
import type { PersonClient } from '../api/person';
import type { Session } from '../api/session';

export type OpenStream = (
  options: Omit<EventStreamOptions, 'auth'> & {
    /** The alerts screen: one tab of the browser keeps its stream open while hidden (PANT-3650). */
    keepsAlerts?: boolean;
  },
) => EventStreamHandle;

export interface Services {
  /** The first screen for an empty install. The offline demo has only the step-by-step wizard. */
  setupPath?: string;
  client: OperationsClient;
  /** What only the signed-in person does here: approving, and giving the model's key. */
  person: PersonClient;
  session: Session;
  openStream: OpenStream;
  /** Where one address serves several companies (s51); absent on an install's own page. */
  door?: Door;
  /** Opens another site's page in this window, for good; tests pass a fake. */
  leave?(url: string): void;
}

export interface Selection {
  slug: string | null;
  select(slug: string): void;
}

const ServicesContext = createContext<Services | null>(null);
const SelectionContext = createContext<Selection>({ slug: null, select: () => {} });

export function ServicesProvider({ services, children }: { services: Services; children: ReactNode }) {
  return <ServicesContext.Provider value={services}>{children}</ServicesContext.Provider>;
}

export function SelectionProvider({ selection, children }: { selection: Selection; children: ReactNode }) {
  return <SelectionContext.Provider value={selection}>{children}</SelectionContext.Provider>;
}

export function useServices(): Services {
  const services = useContext(ServicesContext);
  if (!services) throw new Error('useServices outside ServicesProvider');
  return services;
}

export function useSelection(): Selection {
  return useContext(SelectionContext);
}
