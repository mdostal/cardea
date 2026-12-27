// The guides of the providers setup asks keys for (PANT-3360): what each costs, the numbered steps with the
// exact page, which value goes in which box and, where the provider has a read-only way to ask, a live check.
// Pages and formats were read on 2026-12-23; prices come from `prices.ts` or carry their own date. A format we
// could not confirm is described loosely ("letters and digits") rather than guessed. Plivo and OVH keep their
// guides beside their descriptors.
import type { AdapterGuide, GuideFetch, GuideStep, GuideValue } from '@cardea/conversation';
import { basic, probeKey } from './guide-probe.js';
import {
  carrierPriceLine,
  deepgramPriceLine,
  GEMINI_LIVE_PRICE,
  PRICES_AS_OF,
  speechPriceLine,
  usd,
  XAI_LIVE_PRICE,
} from './prices.js';
import { signUpStep } from './sign-up-links.js';

const bearer = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` });
const at = (values: Readonly<Record<string, string>>, field: string): string => values[field] ?? '';

/** The closing step of a key guide: where the key goes, and that it is kept only here. */
const PASTE: GuideStep = {
  text: 'Paste the key in the box below. Cardea keeps it in this receptionist’s secrets and never shows it again',
};

// Models ---------------------------------------------------------------------------------------------------------

/** An OpenAI API key, for the model, speech or embeddings step that asks for one under `field`. */
export function openaiKeyGuide(field: string): AdapterGuide {
  return {
    provider: 'OpenAI',
    cost: 'OpenAI has no free tier for the API: you buy credit first, and each call is paid from it by how much text or audio it uses. Billed by OpenAI, not Cardea.',
    steps: [
      signUpStep('openai', 'Make an OpenAI platform account, or sign in'),
      {
        text: 'Add a payment card and buy a little credit under Billing',
        url: 'https://platform.openai.com/settings/organization/billing/overview',
      },
      {
        text: 'Create a new secret key and copy it (OpenAI shows it only once)',
        url: 'https://platform.openai.com/api-keys',
      },
      PASTE,
    ],
    values: [
      {
        field,
        where: 'the secret key you just created.',
        looksLike: 'Starts with sk- (often sk-proj-), then a long run of letters and digits.',
      },
    ],
    checkFields: [field],
    check: (values, fetch) =>
      probeKey(
        { provider: 'OpenAI', url: 'https://api.openai.com/v1/models', headers: bearer(at(values, field)), redo: 3 },
        fetch,
      ),
  };
}

/** An xAI API key, for the speech step that asks for one under `field`. */
export function xaiKeyGuide(field: string): AdapterGuide {
  return {
    provider: 'xAI',
    cost: 'You buy credit first, and each reply is paid from it by how many characters are spoken. Billed by xAI, not Cardea.',
    steps: [
      signUpStep('xai', 'Make an xAI account, or sign in, and buy a little credit under Billing'),
      { text: 'Under API keys, create a key and copy it (xAI shows it only once)', url: 'https://console.x.ai/' },
      PASTE,
    ],
    values: [
      {
        field,
        where: 'the API key you just created.',
        looksLike: 'Starts with xai-, then a long run of letters and digits.',
      },
    ],
    checkFields: [field],
    check: (values, fetch) =>
      probeKey(
        { provider: 'xAI', url: 'https://api.x.ai/v1/models', headers: bearer(at(values, field)), redo: 2 },
        fetch,
      ),
  };
}

export const anthropicKeyGuide: AdapterGuide = {
  provider: 'Anthropic',
  cost: 'You buy credit before the first call (at least $5), and each call is paid from it by how much text it uses. Billed by Anthropic, not Cardea.',
  steps: [
    signUpStep('anthropic', 'Sign in to the Claude platform (or make an account) and buy credit under Billing'),
    { text: 'Create an API key and copy it (it is shown only once)', url: 'https://platform.claude.com/keys/api-keys' },
    PASTE,
  ],
  values: [
    {
      field: 'API_KEY',
      where: 'the key you just created.',
      looksLike: 'Starts with sk-ant-, then a long run of letters, digits and dashes.',
    },
  ],
  checkFields: ['API_KEY'],
  check: (values, fetch) =>
    probeKey(
      {
        provider: 'Anthropic',
        url: 'https://api.anthropic.com/v1/models',
        headers: { 'x-api-key': at(values, 'API_KEY'), 'anthropic-version': '2023-06-01' },
        redo: 2,
      },
      fetch,
    ),
};

/** A Gemini API key from Google AI Studio; the models, speech, embeddings and Gemini Live use the same key. */
export function googleKeyGuide(field: string, cost?: string): AdapterGuide {
  return {
    provider: 'Google AI Studio',
    cost:
      cost ??
      'The Gemini API has a free tier with daily limits; past it, or once you turn on billing, each call is paid by use. Billed by Google, not Cardea.',
    steps: [
      {
        text: 'Sign in to Google AI Studio with a Google account and create an API key',
        url: 'https://aistudio.google.com/apikey',
      },
      { text: 'Copy the key. To go past the free limits, turn on billing for its project from the same page' },
      PASTE,
    ],
    values: [
      {
        field,
        where: 'the key AI Studio lists.',
        looksLike: 'Starts with AIza, about 39 letters, digits, dashes and underscores.',
      },
    ],
    checkFields: [field],
    check: (values, fetch) =>
      probeKey(
        {
          provider: 'Google',
          url: 'https://generativelanguage.googleapis.com/v1beta/models',
          headers: { 'x-goog-api-key': at(values, field) },
          redo: 1,
        },
        fetch,
      ),
  };
}

export const xaiLiveCost = `About ${usd(XAI_LIVE_PRICE.minute)} a minute of call (typical price as of ${PRICES_AS_OF}), paid from credit you buy first. Billed by xAI, not Cardea.`;

export const geminiLiveCost = `About ${usd(GEMINI_LIVE_PRICE.minute)} a minute of call, audio in and out, once past the free tier (typical price as of ${PRICES_AS_OF}). Billed by Google, not Cardea.`;

// Speech ---------------------------------------------------------------------------------------------------------

const DEEPGRAM_STEPS: readonly GuideStep[] = [
  signUpStep('deepgram', 'Make a Deepgram account (no card needed; it comes with free credit), or sign in'),
  {
    text: 'In the console open API Keys, create a key with the Member role, and copy it (it is shown only once)',
    url: 'https://console.deepgram.com/',
  },
];

const deepgramValue = (field: string): GuideValue => ({
  field,
  where: 'the Deepgram key you just created.',
  looksLike: 'A long run of letters and digits.',
});

const deepgramCheck = (key: string, redo: number, fetch: GuideFetch) =>
  probeKey(
    {
      provider: 'Deepgram',
      url: 'https://api.deepgram.com/v1/projects',
      headers: { authorization: `Token ${key}` },
      redo,
    },
    fetch,
  );

export const deepgramGuide: AdapterGuide = {
  provider: 'Deepgram',
  cost: `${deepgramPriceLine()} A new account starts with $200 of free credit.`,
  steps: [...DEEPGRAM_STEPS, PASTE],
  values: [deepgramValue('DEEPGRAM_API_KEY')],
  checkFields: ['DEEPGRAM_API_KEY'],
  check: (values, fetch) => deepgramCheck(at(values, 'DEEPGRAM_API_KEY'), 2, fetch),
};

/** Deepgram's key for its Aura voice (`tts.deepgram`): the same key and check as listening. */
export const deepgramSpeechGuide: AdapterGuide = {
  ...deepgramGuide,
  cost: `${speechPriceLine('tts.deepgram')} A new account starts with $200 of free credit.`,
};

// The pages below were read on 2026-12-25 (PANT-3533).

export const elevenlabsGuide: AdapterGuide = {
  provider: 'ElevenLabs',
  cost: `${speechPriceLine('tts.elevenlabs')} The free plan has a small monthly allowance of characters.`,
  steps: [
    signUpStep('elevenlabs', 'Make an ElevenLabs account, or sign in'),
    {
      text: 'Open API keys under Developers, create a key that may use Text to Speech and read Voices, and copy it',
      url: 'https://elevenlabs.io/app/developers/api-keys',
    },
    PASTE,
  ],
  values: [
    {
      field: 'ELEVENLABS_API_KEY',
      where: 'the key you just created.',
      looksLike: 'A long run of letters, digits and underscores.',
    },
  ],
  checkFields: ['ELEVENLABS_API_KEY'],
  // Reading one voice of the account is read-only, and the voice list needs the same permission.
  check: (values, fetch) =>
    probeKey(
      {
        provider: 'ElevenLabs',
        url: 'https://api.elevenlabs.io/v2/voices?page_size=1',
        headers: { 'xi-api-key': at(values, 'ELEVENLABS_API_KEY') },
        redo: 2,
      },
      fetch,
    ),
};

/** The API version every Cartesia request names; Cartesia refuses a request without one. */
export const CARTESIA_VERSION = '2026-08-14';

export const cartesiaGuide: AdapterGuide = {
  provider: 'Cartesia',
  cost: `${speechPriceLine('tts.cartesia')} The free plan has 20,000 characters a month.`,
  steps: [
    signUpStep('cartesia', 'Make a Cartesia account, or sign in'),
    { text: 'Open API Keys, create a key and copy it (it is shown only once)', url: 'https://play.cartesia.ai/keys' },
    PASTE,
  ],
  values: [
    {
      field: 'CARTESIA_API_KEY',
      where: 'the key you just created.',
      looksLike: 'A long run of letters, digits and underscores.',
    },
  ],
  checkFields: ['CARTESIA_API_KEY'],
  check: (values, fetch) =>
    probeKey(
      {
        provider: 'Cartesia',
        url: 'https://api.cartesia.ai/voices?limit=1',
        headers: { ...bearer(at(values, 'CARTESIA_API_KEY')), 'cartesia-version': CARTESIA_VERSION },
        redo: 2,
      },
      fetch,
    ),
};

// Phone carriers -------------------------------------------------------------------------------------------------

const NO_NUMBER_YET: GuideStep = {
  text: 'Do not buy a number in the carrier’s portal. Cardea lists numbers with their monthly price after the review, buys the one you pick and points it here',
};

export const twilioGuide: AdapterGuide = {
  provider: 'Twilio',
  cost: `${carrierPriceLine('twilio')} A new account starts with trial credit (about $15).`,
  steps: [
    signUpStep('twilio', 'Make a Twilio account, or sign in'),
    {
      text: 'Upgrade from the trial and add a payment card under Billing, so calls are not cut off',
      url: 'https://console.twilio.com/us1/billing/manage-billing/billing-overview',
    },
    {
      text: 'The Account SID and Auth Token are under Account Info on the console home page. Copy each into its box',
      url: 'https://console.twilio.com/',
    },
    NO_NUMBER_YET,
  ],
  values: [
    {
      field: 'ACCOUNT_SID',
      where: 'Account SID on the console home page.',
      looksLike: 'AC followed by 32 letters a-f and digits.',
    },
    {
      field: 'AUTH_TOKEN',
      where: 'Auth Token beside it (press Show).',
      looksLike: 'A long run of letters and digits.',
    },
  ],
  checkFields: ['ACCOUNT_SID', 'AUTH_TOKEN'],
  check: (values, fetch) =>
    probeKey(
      {
        provider: 'Twilio',
        url: `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(at(values, 'ACCOUNT_SID'))}.json`,
        headers: { authorization: basic(at(values, 'ACCOUNT_SID'), at(values, 'AUTH_TOKEN')) },
        redo: 3,
      },
      fetch,
    ),
};

export const signalwireGuide: AdapterGuide = {
  provider: 'SignalWire',
  cost: `${carrierPriceLine('signalwire')} Add credit to the Space before buying.`,
  steps: [
    signUpStep(
      'signalwire',
      'Make a SignalWire account, or sign in. Your Space is the address you sign in at, like yourname.signalwire.com',
    ),
    { text: 'In your Space open Billing and add credit, so a number can be bought and calls are paid' },
    {
      text: 'In your Space open API Credentials. Copy the Project ID, and create a token with Management and Numbers access and copy it',
    },
    NO_NUMBER_YET,
  ],
  values: [
    {
      field: 'SPACE',
      where: 'the first part of your Space’s address, before .signalwire.com.',
      looksLike: 'One word, like yourname.',
    },
    {
      field: 'PROJECT_ID',
      where: 'Project ID on the API Credentials page.',
      looksLike: 'Five groups of letters and digits joined by dashes (8-4-4-4-12).',
    },
    {
      field: 'API_TOKEN',
      where: 'the token you created.',
      looksLike: 'Starts with swapi_ (or PT on older Spaces), then letters and digits.',
    },
  ],
  checkFields: ['SPACE', 'PROJECT_ID', 'API_TOKEN'],
  check: (values, fetch) =>
    probeKey(
      {
        provider: 'SignalWire',
        url: `https://${encodeURIComponent(at(values, 'SPACE'))}.signalwire.com/api/laml/2010-04-01/Accounts/${encodeURIComponent(at(values, 'PROJECT_ID'))}`,
        headers: { authorization: basic(at(values, 'PROJECT_ID'), at(values, 'API_TOKEN')) },
        redo: 3,
      },
      fetch,
    ),
};

export const signalwireCallsGuide: AdapterGuide = {
  provider: 'SignalWire and Deepgram',
  cost: `The calls and their audio stream are billed by SignalWire with the number; ${deepgramPriceLine()}`,
  steps: [
    { text: 'In your SignalWire Space open API Credentials and copy the signing key' },
    ...DEEPGRAM_STEPS,
    { text: 'Paste both in their boxes below. Cardea keeps them in this receptionist’s secrets' },
  ],
  values: [
    {
      field: 'SIGNING_KEY',
      where: 'Signing Key on the API Credentials page.',
      looksLike: 'Starts with swpsk_ (or PSK_ on older Spaces), then letters and digits.',
    },
    deepgramValue('DEEPGRAM_API_KEY'),
  ],
  checkFields: ['DEEPGRAM_API_KEY'],
  check: (values, fetch) => deepgramCheck(at(values, 'DEEPGRAM_API_KEY'), 3, fetch),
};

export const telnyxGuide: AdapterGuide = {
  provider: 'Telnyx',
  cost: 'A US number is about $1.00 a month and inbound calls about $0.002 a minute plus the carrier fee (list prices read December 2026). Telnyx asks for a payment before you can buy. Billed by Telnyx, not Cardea.',
  steps: [
    signUpStep('telnyx', 'Make a Telnyx account, or sign in'),
    { text: 'In the portal add a payment method and some balance under Billing', url: 'https://portal.telnyx.com/' },
    {
      text: 'In the portal open Keys & Credentials, create an API key and copy it (it is shown only once)',
      url: 'https://portal.telnyx.com/',
    },
    NO_NUMBER_YET,
  ],
  values: [
    {
      field: 'API_KEY',
      where: 'the API key you just created.',
      looksLike: 'Starts with KEY, then letters, digits and underscores.',
    },
  ],
  checkFields: ['API_KEY'],
  check: (values, fetch) =>
    probeKey(
      { provider: 'Telnyx', url: 'https://api.telnyx.com/v2/balance', headers: bearer(at(values, 'API_KEY')), redo: 3 },
      fetch,
    ),
};

export const telnyxCallsGuide: AdapterGuide = {
  provider: 'Telnyx and Deepgram',
  cost: `The calls are billed by Telnyx with the number; ${deepgramPriceLine()}`,
  steps: [
    {
      text: 'In the Telnyx portal open Keys & Credentials, then Public Key, and copy it',
      url: 'https://portal.telnyx.com/',
    },
    ...DEEPGRAM_STEPS,
    { text: 'Paste both in their boxes below. Cardea keeps them in this receptionist’s secrets' },
  ],
  values: [
    {
      field: 'PUBLIC_KEY',
      where: 'Public Key under Keys & Credentials.',
      looksLike: 'About 44 letters, digits and + / = signs.',
    },
    deepgramValue('DEEPGRAM_API_KEY'),
  ],
  checkFields: ['DEEPGRAM_API_KEY'],
  check: (values, fetch) => deepgramCheck(at(values, 'DEEPGRAM_API_KEY'), 3, fetch),
};

export const bandwidthGuide: AdapterGuide = {
  provider: 'Bandwidth',
  cost: 'Bandwidth has no free trial and sets prices per contract: inbound calls are about $0.0055 a minute and number prices are on request (December 2026). Billed by Bandwidth, not Cardea.',
  steps: [
    signUpStep(
      'bandwidth',
      'Bandwidth opens accounts through its sales team. Ask for one here, or sign in if you have one',
    ),
    {
      text: 'In the Bandwidth App create API credentials with the Numbers and Voice roles, and copy the client ID and secret',
      url: 'https://app.bandwidth.com/',
    },
    {
      text: 'In the same app copy your account ID, and the sub-account (site) and location (SIP peer) numbers are ordered into',
    },
    NO_NUMBER_YET,
  ],
  values: [
    { field: 'ACCOUNT_ID', where: 'your account ID in the Bandwidth App.', looksLike: 'Digits.' },
    {
      field: 'CLIENT_ID',
      where: 'the client ID of the API credentials you made.',
      looksLike: 'Letters, digits and dashes.',
    },
    { field: 'CLIENT_SECRET', where: 'the client secret shown with it (only once).', looksLike: 'Letters and digits.' },
    { field: 'SUB_ACCOUNT_ID', where: 'the sub-account (site) under your account.', looksLike: 'Digits.' },
    { field: 'LOCATION_ID', where: 'the location (SIP peer) inside that sub-account.', looksLike: 'Digits.' },
  ],
};

export const bandwidthCallsGuide: AdapterGuide = {
  provider: 'Deepgram',
  cost: `The calls are billed by Bandwidth with the number; ${deepgramPriceLine()}`,
  steps: [...DEEPGRAM_STEPS, PASTE],
  values: [deepgramValue('DEEPGRAM_API_KEY')],
  checkFields: ['DEEPGRAM_API_KEY'],
  check: (values, fetch) => deepgramCheck(at(values, 'DEEPGRAM_API_KEY'), 2, fetch),
};

export const sinchGuide: AdapterGuide = {
  provider: 'Sinch',
  cost: 'Sinch starts with a free trial; number and call prices depend on the country and are listed at https://sinch.com/voice/pricing/. Billed by Sinch, not Cardea.',
  steps: [
    signUpStep('sinch', 'Make a Sinch account, or sign in'),
    {
      text: 'Open Access keys, create a key, and copy the project ID, the key ID and the key secret (the secret is shown only once)',
      url: 'https://dashboard.sinch.com/settings/access-keys',
    },
    {
      text: 'Open Voice, then Services, and copy the ID of the voice service (create one if there is none)',
      url: 'https://dashboard.sinch.com/',
    },
    NO_NUMBER_YET,
  ],
  values: [
    {
      field: 'PROJECT_ID',
      where: 'Project ID on the Access keys page.',
      looksLike: 'Five groups of letters and digits joined by dashes.',
    },
    {
      field: 'KEY_ID',
      where: 'Key ID of the key you created.',
      looksLike: 'Five groups of letters and digits joined by dashes.',
    },
    {
      field: 'KEY_SECRET',
      where: 'Key secret, shown once when you created the key.',
      looksLike: 'Letters, digits and a few signs.',
    },
    {
      field: 'SERVICE_ID',
      where: 'the ID of the voice service under Voice, Services.',
      looksLike: 'Letters, digits and dashes.',
    },
  ],
  checkFields: ['PROJECT_ID', 'KEY_ID', 'KEY_SECRET', 'SERVICE_ID'],
  check: (values, fetch) =>
    probeKey(
      {
        provider: 'Sinch',
        url: `https://voice.api.sinch.com/v2/projects/${encodeURIComponent(at(values, 'PROJECT_ID'))}/services/${encodeURIComponent(at(values, 'SERVICE_ID'))}`,
        headers: { authorization: basic(at(values, 'KEY_ID'), at(values, 'KEY_SECRET')) },
        redo: 2,
      },
      fetch,
    ),
};

export const sinchCallsGuide: AdapterGuide = {
  ...bandwidthCallsGuide,
  cost: `The calls are billed by Sinch with the number; ${deepgramPriceLine()}`,
};

// Calendars and booking ------------------------------------------------------------------------------------------

export const calcomGuide: AdapterGuide = {
  provider: 'Cal.com',
  cost: 'An API key is free on every Cal.com plan, including the free one. Billed by Cal.com, not Cardea, if you pay for a plan.',
  steps: [
    signUpStep('calcom', 'Make a Cal.com account, or sign in'),
    {
      text: 'Open Settings, Developer, API keys, create a key with no expiry, and copy it (it is shown only once)',
      url: 'https://app.cal.com/settings/developer/api-keys',
    },
    { text: 'Paste the key below. Leave the address empty unless you run Cal.com yourself' },
  ],
  values: [
    {
      field: 'API_KEY',
      where: 'the key you just created.',
      looksLike: 'A long run of letters, digits and underscores.',
    },
  ],
};

export const calendlyGuide = (field: string): AdapterGuide => ({
  provider: 'Calendly',
  cost: 'A personal access token is free; reading your calendar works on any plan. Billed by Calendly, not Cardea, if you pay for a plan.',
  steps: [
    signUpStep('calendly', 'Make a Calendly account, or sign in'),
    {
      text: 'Open Integrations, API and webhooks, generate a personal access token and copy it (it is shown only once)',
      url: 'https://calendly.com/integrations/api_webhooks',
    },
    PASTE,
  ],
  values: [
    {
      field,
      where: 'the token you just generated.',
      looksLike: 'A long run of letters, digits, dots, dashes and underscores (a web token).',
    },
  ],
  checkFields: [field],
  check: (values, fetch) =>
    probeKey(
      { provider: 'Calendly', url: 'https://api.calendly.com/users/me', headers: bearer(at(values, field)), redo: 2 },
      fetch,
    ),
});

/**
 * A Google Cloud client of the operator's own, for the Google calendar, booking and Gmail steps. `clientField` is
 * the step's client id box, when the step has one; the permission itself is given in the browser after the review.
 */
export function googleClientGuide(spec: { api: string; secretField: string; clientField?: string }): AdapterGuide {
  return {
    provider: 'Google Cloud',
    cost: `A Google Cloud project and the ${spec.api} cost nothing for one receptionist's use.`,
    steps: [
      {
        text: `Create a project, find "${spec.api}" and enable it`,
        url: 'https://console.developers.google.com/apis/library',
      },
      {
        text: 'Choose who may use the app; prefer Personal or Internal if offered. With External, publish the app ("In production"): while it is "Testing", the permission ends after seven days',
        url: 'https://console.developers.google.com/auth/audience',
      },
      {
        text: 'Choose "Create client" and the type "Desktop app" (a Web client fails with redirect_uri_mismatch). A client you made for another Google step can be used again',
        url: 'https://console.developers.google.com/auth/clients',
      },
      { text: 'Copy the client id and the client secret into their boxes' },
    ],
    values: [
      ...(spec.clientField === undefined
        ? []
        : [
            {
              field: spec.clientField,
              where: 'Client ID of the Desktop app client.',
              looksLike: 'Digits, a dash, letters and digits, ending in .apps.googleusercontent.com.',
            },
          ]),
      {
        field: spec.secretField,
        where: 'Client secret of the same client.',
        looksLike: 'Letters, digits, dashes and underscores.',
      },
    ],
  };
}

// Channels -------------------------------------------------------------------------------------------------------

export const slackGuide: AdapterGuide = {
  provider: 'Slack',
  cost: 'A Slack app costs nothing; it runs in your own workspace.',
  steps: [
    { text: 'Create a Slack app from scratch in your workspace', url: 'https://api.slack.com/apps' },
    {
      text: 'Under OAuth & Permissions add the bot scopes it needs, install the app to the workspace and copy the Bot User OAuth Token',
    },
    {
      text: 'For socket mode (the default) turn on Socket Mode and create an app-level token with connections:write; for webhook mode copy the Signing Secret under Basic Information instead',
    },
    { text: 'Paste the tokens below. Cardea keeps them in this receptionist’s secrets' },
  ],
  values: [
    { field: 'BOT_TOKEN', where: 'Bot User OAuth Token under OAuth & Permissions.', looksLike: 'Starts with xoxb-.' },
    { field: 'APP_TOKEN', where: 'the app-level token (socket mode only).', looksLike: 'Starts with xapp-.' },
    {
      field: 'SIGNING_SECRET',
      where: 'Signing Secret under Basic Information (webhook mode only).',
      looksLike: 'A run of letters and digits.',
    },
    {
      field: 'NOTICE_DESTINATION',
      where: 'the channel ID for notices, from the channel’s details (optional).',
      looksLike: 'Starts with C, then capital letters and digits.',
    },
  ],
  checkFields: ['BOT_TOKEN'],
  check: (values, fetch) =>
    probeKey(
      {
        provider: 'Slack',
        url: 'https://slack.com/api/auth.test',
        method: 'POST',
        headers: bearer(at(values, 'BOT_TOKEN')),
        redo: 2,
        refused: (body) => {
          const answer = body as { ok?: unknown; error?: unknown } | undefined;
          return answer?.ok === true ? undefined : `it answered ${String(answer?.error ?? 'not ok')}`;
        },
      },
      fetch,
    ),
};

export const telegramGuide: AdapterGuide = {
  provider: 'Telegram',
  cost: 'A Telegram bot costs nothing.',
  steps: [
    {
      text: 'In Telegram open BotFather, send /newbot and answer its two questions (a name and a user name ending in bot)',
      url: 'https://t.me/BotFather',
    },
    { text: 'BotFather answers with the bot’s token. Copy it' },
    PASTE,
  ],
  values: [
    {
      field: 'BOT_TOKEN',
      where: 'the token in BotFather’s answer.',
      looksLike: 'Digits, a colon, then about 35 letters, digits, dashes and underscores.',
    },
    {
      field: 'NOTICE_DESTINATION',
      where: 'the chat ID that gets notices (optional).',
      looksLike: 'Digits, with a minus sign in front for a group.',
    },
  ],
  checkFields: ['BOT_TOKEN'],
  check: (values, fetch) =>
    probeKey(
      {
        provider: 'Telegram',
        url: `https://api.telegram.org/bot${encodeURIComponent(at(values, 'BOT_TOKEN'))}/getMe`,
        redo: 2,
        refused: (body) =>
          (body as { ok?: unknown } | undefined)?.ok === true ? undefined : 'it did not know this token',
      },
      fetch,
    ),
};

export const discordGuide: AdapterGuide = {
  provider: 'Discord',
  cost: 'A Discord bot costs nothing.',
  steps: [
    signUpStep('discord', 'Make a Discord account if you have none'),
    {
      text: 'Create a New Application, open its Bot tab, turn on Message Content Intent, then Reset Token and copy it',
      url: 'https://discord.com/developers/applications',
    },
    { text: 'Under OAuth2 make an invite link with the bot scope and add the bot to your server' },
    PASTE,
  ],
  values: [
    {
      field: 'BOT_TOKEN',
      where: 'the token from the Bot tab.',
      looksLike: 'Three parts of letters, digits, dashes and underscores joined by dots.',
    },
    {
      field: 'NOTICE_DESTINATION',
      where: 'the channel ID that gets notices (optional; right-click the channel, Copy Channel ID).',
      looksLike: 'A long run of digits.',
    },
  ],
  checkFields: ['BOT_TOKEN'],
  check: (values, fetch) =>
    probeKey(
      {
        provider: 'Discord',
        url: 'https://discord.com/api/v10/users/@me',
        headers: { authorization: `Bot ${at(values, 'BOT_TOKEN')}` },
        redo: 2,
      },
      fetch,
    ),
};

// Notes, outreach and characters ---------------------------------------------------------------------------------

export const circlebackGuide: AdapterGuide = {
  provider: 'Circleback',
  cost: 'Circleback is a paid notes service with plans listed at https://circleback.ai/pricing. Billed by Circleback, not Cardea.',
  steps: [
    signUpStep('circleback', 'Sign in to Circleback, or make an account'),
    { text: 'Open Settings, then API keys, create a key and copy it' },
    PASTE,
  ],
  values: [{ field: 'API_KEY', where: 'the key you just created.', looksLike: 'A long run of letters and digits.' }],
};

export const instantlyGuide: AdapterGuide = {
  provider: 'Instantly',
  cost: 'The API is part of Instantly’s paid plans. Billed by Instantly, not Cardea.',
  steps: [
    signUpStep('instantly', 'Sign in to Instantly, or make an account'),
    {
      text: 'Open Settings, Integrations, API keys and create a version 2 key with the leads:read scope; copy it',
      url: 'https://app.instantly.ai/app/settings/integrations',
    },
    PASTE,
  ],
  values: [
    {
      field: 'INSTANTLY_KEY',
      where: 'the API key you just created.',
      looksLike: 'A long run of letters, digits and signs.',
    },
  ],
  checkFields: ['INSTANTLY_KEY'],
  check: (values, fetch) =>
    probeKey(
      {
        provider: 'Instantly',
        url: 'https://api.instantly.ai/api/v2/workspaces/current',
        headers: bearer(at(values, 'INSTANTLY_KEY')),
        redo: 2,
      },
      fetch,
    ),
};

export const heyreachGuide: AdapterGuide = {
  provider: 'HeyReach',
  cost: 'The API is part of HeyReach’s paid plans. Billed by HeyReach, not Cardea.',
  steps: [
    signUpStep('heyreach', 'Sign in to HeyReach, or make an account'),
    { text: 'Open Integrations, then HeyReach API, create a key and copy it' },
    PASTE,
  ],
  values: [
    {
      field: 'HEYREACH_KEY',
      where: 'the API key you just created.',
      looksLike: 'A long run of letters, digits and signs.',
    },
  ],
  checkFields: ['HEYREACH_KEY'],
  check: (values, fetch) =>
    probeKey(
      {
        provider: 'HeyReach',
        url: 'https://api.heyreach.io/api/public/auth/CheckApiKey',
        headers: { 'x-api-key': at(values, 'HEYREACH_KEY') },
        redo: 2,
      },
      fetch,
    ),
};

/** Both outreach tools: the HeyReach steps follow the Instantly ones, each with its own check. */
export const outreachBothGuide: AdapterGuide = {
  provider: 'Instantly and HeyReach',
  cost: 'The APIs are part of each tool’s paid plans. Billed by Instantly and HeyReach, not Cardea.',
  steps: [...instantlyGuide.steps.slice(0, 2), ...heyreachGuide.steps.slice(0, 2), PASTE],
  values: [...instantlyGuide.values, ...heyreachGuide.values],
  step: 'instantly_key',
  checkFields: ['INSTANTLY_KEY'],
  check: instantlyGuide.check,
};

export const flayrGuide: AdapterGuide = {
  provider: 'flayr',
  cost: 'Importing a character costs nothing in Cardea; the flayr account is yours.',
  steps: [
    signUpStep('flayr', 'Sign in to flayr'),
    { text: 'Open API keys and create a read key for your brand; copy it' },
    { text: 'Paste the key below, then the ID of the character to import' },
  ],
  values: [
    { field: 'API_KEY', where: 'the read key you just created.', looksLike: 'A long run of letters and digits.' },
  ],
  checkFields: ['API_KEY'],
  check: (values, fetch) =>
    probeKey(
      {
        provider: 'flayr',
        url: 'https://flayr.social/api/v2/characters?status=all',
        headers: bearer(at(values, 'API_KEY')),
        redo: 2,
      },
      fetch,
    ),
};

export const recallGuide: AdapterGuide = {
  provider: 'Recall.ai',
  cost: 'Recall.ai charges for the time its bot spends in a meeting; its prices are at https://www.recall.ai/pricing. Billed by Recall.ai, not Cardea; meetings.max_minutes and meetings.max_joins_per_day limit it.',
  steps: [
    signUpStep('recall', 'Make a Recall.ai account in the us-west-2 region, or sign in'),
    { text: 'In its dashboard open Developers, API Keys & Secrets, create an API key and copy it' },
    { text: 'On the same page copy the workspace secret its requests are signed with' },
    { text: 'Paste both below. Cardea keeps them in this receptionist’s secrets' },
  ],
  values: [
    { field: 'API_KEY', where: 'the API key you just created.', looksLike: 'A long run of letters and digits.' },
    { field: 'SIGNING_SECRET', where: 'the workspace secret.', looksLike: 'Starts with whsec_.' },
  ],
};

// Servers to rent -------------------------------------------------------------------------------------------------

/** The last step of a host guide: the quote and the rental continue at the terminal, which takes the token. */
const hostTerminal = (provider: string): GuideStep => ({
  text: `At the terminal run cardea host quote --provider ${provider} and type the token when asked. Cardea shows the monthly price before anything is rented and does not save the token`,
});

const HOST_COST = (name: string) =>
  `Cardea reads each plan’s monthly price from ${name} with your token and shows it before you approve a rental. Billed by ${name}, not Cardea.`;

export const hetznerGuide: AdapterGuide = {
  provider: 'Hetzner',
  cost: HOST_COST('Hetzner'),
  steps: [
    signUpStep('hetzner', 'Make a Hetzner account, or sign in'),
    {
      text: 'In the Cloud Console open a project, then Security, API tokens, and generate a Read & Write token; copy it',
      url: 'https://console.hetzner.com/',
    },
    { text: 'In the same project add your SSH key under Security, SSH keys; the rental asks for its ID' },
    hostTerminal('host.hetzner'),
  ],
  values: [],
};

export const ionosGuide: AdapterGuide = {
  provider: 'IONOS',
  cost: HOST_COST('IONOS'),
  steps: [
    signUpStep('ionos', 'Make an IONOS Cloud account, or sign in'),
    {
      text: 'In the Data Center Designer open Management, Token Manager, and generate a token for the contract; copy it',
      url: 'https://dcd.ionos.com/',
    },
    hostTerminal('host.ionos'),
  ],
  values: [],
};

// Vultr's pages answer scripted requests with 403, so these two addresses were not confirmed on 2026-12-23.
export const vultrGuide: AdapterGuide = {
  provider: 'Vultr',
  cost: HOST_COST('Vultr'),
  steps: [
    signUpStep('vultr', 'Make a Vultr account, or sign in'),
    { text: 'Open Account, API, turn on the API and copy the key', url: 'https://my.vultr.com/settings/#settingsapi' },
    hostTerminal('host.vultr'),
  ],
  values: [],
};

export const digitaloceanGuide: AdapterGuide = {
  provider: 'DigitalOcean',
  cost: HOST_COST('DigitalOcean'),
  steps: [
    signUpStep('digitalocean', 'Make a DigitalOcean account, or sign in'),
    { text: 'Add a payment method under Billing', url: 'https://cloud.digitalocean.com/account/billing' },
    {
      text: 'Generate a personal access token with read and write scope, and copy it',
      url: 'https://cloud.digitalocean.com/account/api/tokens',
    },
    hostTerminal('host.digitalocean'),
  ],
  values: [],
};
