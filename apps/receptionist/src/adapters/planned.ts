// The adapters this build plans but has not built (PANT-3021). Every option a study recommends gets
// an adapter; until it is built, the menus show it greyed as "planned" with the ticket that builds
// it, and nothing can choose it. A planned entry is a different type from `AdapterDescriptor`: it has
// no `create`, no settings and no steps, so the registry cannot hold it and no receptionist can be
// handed one. The test in test/adapters/planned.test.ts fails when a planned id is also registered.
//
// When a ticket builds its adapter, the same PR deletes the entry here and registers the real one in
// `adapters/index.ts` (and gives it its words in labels.ts). Plain data: nothing is imported, so the
// docs, the wizard and the operator UI read one table.
//
// The studies: docs/research/carriers.md (phone carriers) and the hosting plan (servers to rent).

/** One adapter that is planned and not built. */
export interface PlannedAdapter {
  /** The id it will have: `<capability>.<name>`, the id an answers file or `settings adapter` would name. */
  readonly id: string;
  readonly capability: string;
  /** What the operator reads, in plain words (PANT-2740). */
  readonly label: string;
  /** One line on what it will do. */
  readonly about: string;
  /** The ticket that builds it. */
  readonly ticket: string;
}

/**
 * The capability the server providers are planned under. It is not one of the application's
 * capabilities yet (PANT-3022 adds it, with `host.ovh-us`): it is listed here so the choices show
 * greyed in "Where it runs" before the capability exists, and `adapters list host` answers.
 */
export const HOST_CAPABILITY = 'host';

export const PLANNED_ADAPTERS: readonly PlannedAdapter[] = Object.freeze([
  // Phone carriers, from docs/research/carriers.md. Each is the carrier account that holds the number;
  // the phone line and the speech come with it when it is built.
  {
    id: 'numbers.signalwire',
    capability: 'numbers',
    label: 'SignalWire',
    about: 'A phone company account that holds your number; next after Plivo in the carrier study.',
    ticket: 'PANT-3023',
  },
  {
    id: 'numbers.telnyx',
    capability: 'numbers',
    label: 'Telnyx',
    about: 'A phone company account that holds your number; for accounts that have passed its identity check.',
    ticket: 'PANT-3024',
  },
  {
    id: 'numbers.sip-trunk',
    capability: 'numbers',
    label: 'A phone line from a SIP trunk company',
    about: 'Calls reach Cardea over a SIP trunk, from Commio first, then Flowroute, DIDWW, voip.ms or Plivo Zentrunk.',
    ticket: 'PANT-3025',
  },
  {
    id: 'numbers.bandwidth',
    capability: 'numbers',
    label: 'Bandwidth',
    about: 'A phone company account that holds your number.',
    ticket: 'PANT-3026',
  },
  {
    id: 'numbers.sinch',
    capability: 'numbers',
    label: 'Sinch',
    about: 'A phone company account that holds your number.',
    ticket: 'PANT-3027',
  },
  // Servers to rent, for the "rent a server for me" choice of "Where it runs". Each is approval-required
  // when it is built (D41); OVH US is first.
  {
    id: 'host.ovh-us',
    capability: HOST_CAPABILITY,
    label: 'OVH (United States)',
    about: 'Rents a server for you at OVH in the United States, after you approve it at the terminal.',
    ticket: 'PANT-3022',
  },
  {
    id: 'host.netcup',
    capability: HOST_CAPABILITY,
    label: 'Netcup',
    about: 'Rents a server for you at Netcup, after you approve it at the terminal.',
    ticket: 'PANT-3028',
  },
  {
    id: 'host.ionos',
    capability: HOST_CAPABILITY,
    label: 'IONOS',
    about: 'Rents a server for you at IONOS, after you approve it at the terminal.',
    ticket: 'PANT-3029',
  },
  {
    id: 'host.contabo',
    capability: HOST_CAPABILITY,
    label: 'Contabo',
    about: 'Rents a server for you at Contabo, after you approve it at the terminal.',
    ticket: 'PANT-3030',
  },
  {
    id: 'host.hetzner',
    capability: HOST_CAPABILITY,
    label: 'Hetzner',
    about: 'Rents a server for you at Hetzner, after you approve it at the terminal.',
    ticket: 'PANT-3031',
  },
  {
    id: 'host.vultr',
    capability: HOST_CAPABILITY,
    label: 'Vultr',
    about: 'Rents a server for you at Vultr, after you approve it at the terminal.',
    ticket: 'PANT-3032',
  },
  {
    id: 'host.digitalocean',
    capability: HOST_CAPABILITY,
    label: 'DigitalOcean',
    about: 'Rents a server for you at DigitalOcean, after you approve it at the terminal.',
    ticket: 'PANT-3033',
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

/** The words a refusal of a planned entry uses; the ticket is always named. */
export function plannedRefusalFor(entry: PlannedAdapter): string {
  return `${entry.label} is planned, not built yet (${entry.ticket}); it cannot be chosen until that ticket is done.`;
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
