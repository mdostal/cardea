// What a live `scripts/live-acceptance --spend` run takes from the setup wizard (PANT-2788), and the
// refusal it gives when the wizard does not hold it. Providers, keys and numbers come from the wizard
// (D45): the run reads the operator's own wizard home and asks for nothing else. When something is
// missing it refuses before anything is called, bought or spent, and names each missing item with the
// wizard command that gives it.

/** The receptionist the run reads in the wizard home, as `cardea settings show <slug> --json` gives it. */
export interface WizardReceptionist {
  slug: string;
  /** Adapter per capability, with the adapter's settings line (`key=value, ...`). */
  adapters: { capability: string; adapter: string | null; settings: string }[];
}

/** What the run found in the wizard home. */
export interface WizardFound {
  home: string;
  /** False when there is no initialised home at `home`. */
  homeExists: boolean;
  /** The receptionists of the home that answer calls with Plivo. */
  plivoReceptionists: string[];
  /** The one the run reads; undefined when none or several (and no `--slug`). */
  receptionist?: WizardReceptionist;
  /** Which of the keys the run uses the home's secrets hold. */
  keys: { plivoAuthId: boolean; plivoAuthToken: boolean; deepgram: boolean };
  /** A public address is named: CARDEA_LIVE_PUBLIC_URL with CARDEA_LIVE_PROXY_PORT. */
  publicAddress: boolean;
  /** Programs of this machine the run needs and did not find (the container server's podman and ssh). */
  missingTools: string[];
}

/** One adapter's settings line as a map; values keep any `=` after the first. */
export function settingsOf(line: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (line === '-' || line === 'fixed') return out;
  for (const part of line.split(/,\s+(?=[\w.-]+=)/)) {
    const at = part.indexOf('=');
    if (at > 0) out[part.slice(0, at).trim()] = part.slice(at + 1).trim();
  }
  return out;
}

/** The model the wizard chose for `r`, as setup answers (adapter and its non-secret settings). */
export function modelAnswers(r: WizardReceptionist): Record<string, string> | undefined {
  const llm = r.adapters.find((a) => a.capability === 'llm');
  if (!llm?.adapter) return undefined;
  const answers: Record<string, string> = { 'adapters.llm': llm.adapter };
  for (const [key, value] of Object.entries(settingsOf(llm.settings))) answers[`${llm.adapter}.${key}`] = value;
  return answers;
}

/** The number the wizard set up for `r` (E.164), if any. */
export function wizardNumber(r: WizardReceptionist): string | undefined {
  const numbers = r.adapters.find((a) => a.capability === 'numbers');
  const e164 = numbers?.adapter ? settingsOf(numbers.settings).e164 : undefined;
  return e164 && /^\+[1-9]\d{6,14}$/.test(e164) ? e164 : undefined;
}

/**
 * Why a live run cannot start with what the wizard holds, as the lines to print; empty when it can.
 * Each line names what is missing and the command that gives it. Nothing here is a secret.
 */
export function refusal(found: WizardFound): string[] {
  const head = 'live-acceptance: refused; nothing was called, bought or spent.';
  if (!found.homeExists) {
    return [
      head,
      `There is no Cardea home at ${found.home}. A live run uses only what the setup wizard holds:`,
      '  run `cardea init` and choose Plivo under Phone provider, or name the home with --from <home>.',
    ];
  }
  if (!found.receptionist) {
    const which =
      found.plivoReceptionists.length === 0
        ? `No receptionist in ${found.home} answers calls with Plivo:`
        : `Several receptionists in ${found.home} answer calls with Plivo (${found.plivoReceptionists.join(', ')}); name one with --slug <slug>, or:`;
    return [head, which, '  run `cardea settings wizard <slug> phone` and choose Plivo.'];
  }
  const slug = found.receptionist.slug;
  const missing: string[] = [];
  if (!found.keys.plivoAuthId || !found.keys.plivoAuthToken) {
    const which = [
      ...(found.keys.plivoAuthId ? [] : ['Auth ID']),
      ...(found.keys.plivoAuthToken ? [] : ['auth token']),
    ].join(' and ');
    missing.push(`  - the Plivo account's ${which}: cardea settings wizard ${slug} numbers`);
  }
  if (!found.keys.deepgram) missing.push(`  - the Deepgram speech key: cardea settings wizard ${slug} channel`);
  if (!modelAnswers(found.receptionist)) missing.push(`  - a conversation model: cardea settings wizard ${slug} llm`);
  if (!wizardNumber(found.receptionist)) {
    missing.push(`  - a phone number on the Plivo account: cardea settings wizard ${slug} phone`);
  }
  if (!found.publicAddress) {
    missing.push(
      '  - a public address for the run: CARDEA_LIVE_PUBLIC_URL, an https address that reaches CARDEA_LIVE_PROXY_PORT on this machine',
    );
  }
  for (const tool of found.missingTools) {
    missing.push(`  - ${tool} on PATH: the move to your own server runs against a local container over SSH`);
  }
  if (missing.length === 0) return [];
  return [head, `The wizard's receptionist ${slug} in ${found.home} does not hold:`, ...missing];
}
