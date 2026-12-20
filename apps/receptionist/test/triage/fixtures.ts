// Triage fixtures (PANT-2942): invented firms and people on `.example` domains, a fake RDAP lookup and
// a fake model. Nothing here reaches a network or a real model.
import type { LlmAdapter, LlmRequest, LlmResponse } from '@cardea/conversation';
import type { DomainAge, DomainLookup } from '../../src/contracts/domain-lookup.js';
import type { Classification } from '../../src/triage/classify.js';
import type { TriageInput } from '../../src/triage/types.js';

/** The invented free-mail provider of these fixtures. */
export const FREE_MAIL = 'freemail.example';
export const RECEIVED = '2026-12-14T15:00:00.000Z';

const daysBefore = (days: number) => new Date(Date.parse(RECEIVED) - days * 86_400_000).toISOString();

/** A fake domain lookup: registration ages in days by domain; any other domain fails as given. */
export function fakeDomains(
  ages: Record<string, number>,
  otherwise: DomainAge = { kind: 'failed', reason: 'not_found' },
): DomainLookup & { asked: string[] } {
  const asked: string[] = [];
  return {
    id: 'domain_lookup.fake',
    asked,
    async registered(domain) {
      asked.push(domain);
      const days = ages[domain];
      return days === undefined ? otherwise : { kind: 'found', registeredAt: daysBefore(days) };
    },
  };
}

/** A lookup that cannot be reached. */
export const unreachableDomains = (): DomainLookup & { asked: string[] } =>
  fakeDomains({}, { kind: 'failed', reason: 'unreachable' });

/** A fake model that answers each classification with `answer` (anything, to test bad answers too). */
export function fakeClassifier(answer: Classification | Record<string, unknown> | Error): LlmAdapter & {
  calls: LlmRequest<unknown>[];
} {
  const calls: LlmRequest<unknown>[] = [];
  return {
    id: 'llm.fake',
    calls,
    async generate<T>(req: LlmRequest<T>): Promise<LlmResponse<T>> {
      calls.push(req as LlmRequest<unknown>);
      if (answer instanceof Error) throw answer;
      return { value: answer as T, usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop', model: 'fake' };
    },
  };
}

const base = (over: Partial<TriageInput>): TriageInput => ({
  channel: { id: 'channel.gmail', kind: 'message' },
  thread: 'thread-0001',
  messageId: 'msg-0001',
  from: { address: 'someone@hireventure.example' },
  body: '',
  receivedAt: RECEIVED,
  ...over,
});

/** A free-mail sender who signs as a partner at Northbridge Partners. */
export const partnerOnFreeMail = (dmarc: 'pass' | 'fail' = 'pass'): TriageInput =>
  base({
    thread: 'thread-partner',
    from: { address: 'avery.stone@freemail.example', displayName: 'Avery Stone' },
    subject: 'Board advisory opportunity',
    body: [
      'Hello,',
      '',
      'We are looking for an advisor for one of our portfolio companies and your background stood out.',
      'Could you send a short bio and your availability for a call this week?',
      '',
      'Best regards,',
      'Avery Stone',
      'Managing Partner',
      'Northbridge Partners',
    ].join('\n'),
    auth: { spf: 'pass', dkim: 'pass', dmarc, dmarcDomain: FREE_MAIL },
  });

/** A sender on a domain registered 5 days ago, whose mail has no SPF. */
export const youngDomainNoSpf = (): TriageInput =>
  base({
    thread: 'thread-young',
    from: { address: 'jobs@quickhire-careers.example', displayName: 'Quickhire Careers' },
    subject: 'Remote role for you',
    body: 'We have a remote developer role for you. Reply to start onboarding today.',
    auth: { spf: 'none', dkim: 'none', dmarc: 'none' },
  });

/** A fractional CTO subject over a body that describes a senior developer job. */
export const ctoSubjectDeveloperBody = (agency = false): TriageInput =>
  base({
    thread: agency ? 'thread-agency' : 'thread-mismatch',
    from: { address: 'morgan@hireventure.example', displayName: 'Morgan Lee' },
    subject: 'Fractional CTO opportunity',
    body: [
      'Hi,',
      '',
      agency
        ? 'I am reaching out on behalf of my client, a growing logistics company.'
        : 'We are a growing logistics company.',
      'We are hiring a Senior Software Engineer to join the platform team of 6 and build our routing services in TypeScript.',
      'The role is remote with two days a month on site, reporting to the head of product, for a 12 month contract at $95 per hour.',
      '',
      'Morgan Lee',
    ].join('\n'),
    auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass', dmarcDomain: 'hireventure.example' },
  });

/** A known contact with DMARC passing for their own domain, asking for a meeting. */
export const knownClient = (over: Partial<TriageInput> = {}): TriageInput =>
  base({
    thread: 'thread-client',
    from: { address: 'quinn@lindenworks.example', displayName: 'Quinn Harper' },
    subject: 'Catch up next week?',
    body: 'Hi, could we find thirty minutes next week to go over the next phase of the project? Thanks, Quinn',
    auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass', dmarcDomain: 'lindenworks.example' },
    contact: { level: 'clients' },
    ...over,
  });

/** An ordinary inbound note on an established domain, from nobody the operator stored. */
export const unknownButClean = (): TriageInput =>
  knownClient({ thread: 'thread-unknown', contact: undefined, from: { address: 'pat@lindenworks.example' } });

export const ESTABLISHED: Record<string, number> = {
  'hireventure.example': 4000,
  'lindenworks.example': 6000,
  'quickhire-careers.example': 5,
  'quillhouse-studio.example': 2500,
};

/**
 * PANT-2996: an executive-ghostwriting studio that books a slot to "network" and "be useful" with no
 * client project and no ask to buy. An invented studio on an `.example` domain; no real person.
 */
export const softNetworkingVendor = (over: Partial<TriageInput> = {}): TriageInput =>
  base({
    thread: 'thread-networking',
    from: { address: 'jordan@quillhouse-studio.example', displayName: 'Jordan Reyes' },
    subject: 'Quick intro',
    body: [
      'Hi,',
      '',
      'I run Quillhouse Studio. We ghostwrite LinkedIn posts and newsletters for founders and executives.',
      'No agenda here, I just want to be useful and network: I am getting in front of more founders this year',
      'and would love to swap referrals with people who work with early-stage teams.',
      '',
      'Jordan',
    ].join('\n'),
    auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass', dmarcDomain: 'quillhouse-studio.example' },
    ...over,
  });

/** The same studio with a direct ask to buy: a pitch, even though it says "network". */
export const networkingFramedPitch = (): TriageInput =>
  softNetworkingVendor({
    thread: 'thread-networking-pitch',
    body: [
      'Hi,',
      '',
      'I run Quillhouse Studio. We help founders grow their audience with our ghostwriting services.',
      'Would love to connect and network. Book a quick demo this week and get a free audit of your profile.',
      '',
      'Jordan',
    ].join('\n'),
  });
