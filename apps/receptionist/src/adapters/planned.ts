// The adapters this build plans but has not built. Every option a study recommends gets
// an adapter; until it is built, the menus show it greyed as "planned",
// and nothing can choose it. A planned entry is a different type from `AdapterDescriptor`: it has
// no `create`, no settings and no steps, so the registry cannot hold it and no receptionist can be
// handed one. The test in test/adapters/planned.test.ts fails when a planned id is also registered.
//
// When an adapter is built, the same pull request deletes the entry here and registers the real one in
// `adapters/index.ts` (and gives it its words in labels.ts). Plain data: nothing is imported, so the
// docs, the wizard and the operator UI read one table.
//
// The studies: docs/research/carriers.md (phone carriers) and the hosting plan (servers to rent).

/** One adapter that is planned and not built. */
export interface PlannedAdapter {
  /** The id it will have: `<capability>.<name>`, the id an answers file or `settings adapter` would name. */
  readonly id: string;
  readonly capability: string;
  /** What the operator reads, in plain words. */
  readonly label: string;
  /** One line on what it will do. */
  readonly about: string;
}

export const HOST_CAPABILITY = 'host';
export const LOOKUP_CAPABILITY = 'lookup';

export const PLANNED_ADAPTERS: readonly PlannedAdapter[] = Object.freeze([
  // Phone carriers, from docs/research/carriers.md: all built (Plivo, Twilio, SignalWire, Telnyx,
  // Bandwidth, Sinch and the SIP trunk), so none is planned.
  // Look-ups for the call screen: a search service gets the words looked up, so it
  // is approval-required to choose and the meeting announcement gains "and may look up names mentioned".
  {
    id: 'lookup.search',
    capability: LOOKUP_CAPABILITY,
    label: 'Search service',
    about: 'Looks up names heard in a meeting with a search service, which then sees those words.',
  },
  // Servers to rent, for the "rent a server for me" choice of "Where it runs". Each is approval-required
  // when it is built; OVH US is first.
  {
    id: 'host.netcup',
    capability: HOST_CAPABILITY,
    label: 'Netcup',
    about: 'Rents a server for you at Netcup, after you approve it at the terminal.',
  },
  {
    id: 'host.contabo',
    capability: HOST_CAPABILITY,
    label: 'Contabo',
    about: 'Rents a server for you at Contabo, after you approve it at the terminal.',
  },
]);

/** The planned entries of one capability, in the order they are listed. */
export function plannedFor(capability: string): readonly PlannedAdapter[] {
  return PLANNED_ADAPTERS.filter((entry) => entry.capability === capability);
}

/** The capabilities that have planned entries, in the order they first appear. */
export function plannedCapabilities(): readonly string[] {
  return [...new Set(PLANNED_ADAPTERS.map((entry) => entry.capability))];
}

/** The planned entry with this id, or undefined (a built adapter, or no adapter at all). */
export function plannedAdapter(id: string): PlannedAdapter | undefined {
  return PLANNED_ADAPTERS.find((entry) => entry.id === id);
}

/** The words a refusal of a planned entry uses. */
export function plannedRefusalFor(entry: PlannedAdapter): string {
  return `${entry.label} is planned, not built yet; it cannot be chosen until it is built.`;
}

/**
 * The refusal for `value` when it names a planned entry (by its id, or by the part after the dot that
 * a short choice such as `reach.carrier` uses), or undefined. `capability` narrows the short name.
 */
export function plannedRefusal(value: unknown, capability?: string): string | undefined {
  if (typeof value !== 'string') return undefined;
  const entry = PLANNED_ADAPTERS.find(
    (candidate) =>
      candidate.id === value ||
      (capability !== undefined && candidate.capability === capability && candidate.id === `${capability}.${value}`),
  );
  return entry === undefined ? undefined : plannedRefusalFor(entry);
}
