// Inbound triage of one receptionist's mail connections (PANT-2985, S13.7b), as the running service
// composes it: the code router over a domain lookup and the receptionist's own model, with the contact
// levels and the calendar policy's working hours read as each message is vetted.
//
// The domain lookup is a fixed adapter, not a registered capability with a wizard step (D16/D19
// considered): RDAP is public, needs no account, key or setting, and sends only the domain name. One
// lookup serves every connection of the receptionist, so its cache does too. Tests pass a fake.
import type { LlmAdapter } from '@cardea/conversation';
import { rdapDomainLookup } from '../adapters/domain-lookup/rdap.js';
import type { DomainLookup } from '../contracts/domain-lookup.js';
import type { HomePath } from '../home/resolve.js';
import { readCalendarPolicy, storedContactLevels } from '../policy/index.js';
import { policyFallbacks } from '../policy/slots.js';
import { contextAsksOf } from '../settings/context-asks.js';
import { readSettings } from '../settings/service.js';
import type { Slug } from '../store/slug.js';
import type { Store } from '../store/sqlite.js';
import { createTriage, type MailTriage, mailTriage, type TriageWorkingHours, workingHoursOf } from '../triage/index.js';
import type { HomeRuntime } from './adapters.js';

export interface InboundTriageDeps {
  home: HomePath;
  slug: Slug;
  /** The open home: the receptionist's model comes from its resolver. */
  runtime(): HomeRuntime;
  /** In place of RDAP. */
  domains?: DomainLookup;
}

/**
 * The triage factory of one receptionist: given its store and a connection key, the mail triage of that
 * connection. The model is resolved at each classification, so a changed model applies at once; a
 * receptionist without a usable model is triaged by the rules alone (the classification counts as failed).
 */
export function inboundTriage(deps: InboundTriageDeps): (store: Store, connection: string) => MailTriage {
  const model: LlmAdapter = {
    id: 'llm.receptionist',
    async generate(request) {
      const resolved = await deps.runtime().resolver.get(deps.slug, 'llm');
      if (!resolved.ok) throw new Error(`${deps.slug} has no usable model`);
      return (resolved.instance as LlmAdapter).generate(request);
    },
  };
  const triage = createTriage({ domains: deps.domains ?? rdapDomainLookup(), llm: model });
  // A policy that cannot be read gives no working hours; it never stops a message being routed.
  const policy = () => {
    try {
      return readCalendarPolicy(deps.home, deps.slug)?.policy;
    } catch {
      return undefined;
    }
  };
  const workingHours = (): TriageWorkingHours | undefined => {
    const read = policy();
    return read === undefined ? undefined : workingHoursOf(read);
  };
  // The context-first ask (PANT-2946): the operator's lines as the settings hold them, and the policy's
  // fallbacks from now.
  const fallbacks = () => {
    const read = policy();
    return read === undefined ? undefined : policyFallbacks(read, Date.now());
  };
  return (store, connection) =>
    mailTriage({
      triage,
      store,
      connection,
      contacts: storedContactLevels(store),
      workingHours,
      contextAsks: async () => contextAsksOf((await readSettings(store)).document),
      fallbacks,
    });
}
