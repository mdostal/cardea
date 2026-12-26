// Every page where setup sends a person to make an account with a provider (PANT-3528), in one table. A provider
// with a referral programme Cardea's makers have joined gets a `referral` link beside its plain one; the guide
// then says so next to the link. No provider has one yet: joining is the operator's step (docs/sign-up-links.md).
//
// Nothing that orders or recommends providers reads this file, and a test holds that: which provider setup
// suggests never depends on whether a link earns anything.
//
// An install switches referral links off (`sign_up.referrals off`) or puts its own page in place of one
// (`sign_up.links`); `useSignUpChoice` takes that choice when the install's settings are read.
import type { GuideStep } from '@cardea/conversation';

/** What the guide says next to a referral link, word for word. */
export const SIGN_UP_DISCLOSURE = "Cardea's makers may earn something if you sign up here. It costs you nothing extra.";

export interface SignUpLink {
  /** The provider's own sign-up page, with nothing added. */
  plain: string;
  /** The same page through a programme Cardea's makers have joined. Left out until one is joined. */
  referral?: string;
}

export const SIGN_UP_LINKS = {
  anthropic: { plain: 'https://platform.claude.com/spending/billing' },
  bandwidth: { plain: 'https://www.bandwidth.com/contact/' },
  calcom: { plain: 'https://app.cal.com/signup' },
  calendly: { plain: 'https://calendly.com/signup' },
  circleback: { plain: 'https://circleback.ai/' },
  deepgram: { plain: 'https://console.deepgram.com/signup' },
  digitalocean: { plain: 'https://cloud.digitalocean.com/registrations/new' },
  discord: { plain: 'https://discord.com/register' },
  flayr: { plain: 'https://flayr.social/' },
  heyreach: { plain: 'https://app.heyreach.io/' },
  hetzner: { plain: 'https://accounts.hetzner.com/signUp' },
  instantly: { plain: 'https://app.instantly.ai/auth/signup' },
  ionos: { plain: 'https://cloud.ionos.com/compute/sign-up' },
  openai: { plain: 'https://platform.openai.com/signup' },
  ovh: { plain: 'https://us.ovhcloud.com/auth/' },
  plivo: { plain: 'https://cx.plivo.com/signup' },
  recall: { plain: 'https://us-west-2.recall.ai/' },
  signalwire: { plain: 'https://signalwire.com/signup' },
  sinch: { plain: 'https://dashboard.sinch.com/signup' },
  telnyx: { plain: 'https://telnyx.com/sign-up' },
  twilio: { plain: 'https://www.twilio.com/try-twilio' },
  vultr: { plain: 'https://www.vultr.com/register/' },
} as const satisfies Readonly<Record<string, SignUpLink>>;

export type SignUpProvider = keyof typeof SIGN_UP_LINKS;

export const SIGN_UP_PROVIDERS = Object.keys(SIGN_UP_LINKS) as SignUpProvider[];

export function isSignUpProvider(name: string): name is SignUpProvider {
  return Object.hasOwn(SIGN_UP_LINKS, name);
}

/** What an install chose: whether referral links are shown, and its own page per provider. */
export interface SignUpChoice {
  referrals: boolean;
  replaced: Readonly<Partial<Record<SignUpProvider, string>>>;
}

export const DEFAULT_SIGN_UP_CHOICE: SignUpChoice = Object.freeze({ referrals: true, replaced: Object.freeze({}) });

let choice: SignUpChoice = DEFAULT_SIGN_UP_CHOICE;

/** Takes the install's choice; the guides read it each time a link is shown. */
export function useSignUpChoice(next: SignUpChoice): void {
  choice = next;
}

/** The page to send a person to, and the disclosure to show beside it when the page earns anything. */
export function signUpLink(
  provider: SignUpProvider,
  chosen: SignUpChoice = choice,
): { url: string; disclosure?: string } {
  const own = chosen.replaced[provider];
  if (own !== undefined) return { url: own };
  const link: SignUpLink = SIGN_UP_LINKS[provider];
  if (chosen.referrals && link.referral !== undefined) return { url: link.referral, disclosure: SIGN_UP_DISCLOSURE };
  return { url: link.plain };
}

/** A guide step that sends the person to make an account: its page is looked up here whenever it is shown. */
export function signUpStep(provider: SignUpProvider, text: string): GuideStep {
  return {
    text,
    signUp: provider,
    get url() {
      return signUpLink(provider).url;
    },
    get disclosure() {
      return signUpLink(provider).disclosure;
    },
  };
}
