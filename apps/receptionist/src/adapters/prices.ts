// Typical prices the wizard shows before anything is bought (PANT-3164, persona finding f14). Every figure
// is a dated list price from Cardea's own research, never fetched live: the wizard has no key when it shows
// them. Each is billed by the provider named, never by Cardea (D8). Update the figure, its date and its
// source together.

/** The month the figures below were read, as the wizard says it. */
export const PRICES_AS_OF = 'December 2026';

/** What one phone carrier typically charges for a US local number and its inbound minutes. */
export interface CarrierPrice {
  /** The carrier as the operator reads it. */
  name: string;
  /** US dollars a month for one local number. */
  numberMonthly: number;
  /** US dollars a minute for an inbound call, with the carrier's audio stream or speech when it bills one. */
  callMinute: number;
  /** True when the carrier's own speech is in `callMinute`; otherwise a separate speech service is billed. */
  speechIncluded: boolean;
}

export const CARRIER_PRICES: Readonly<Record<string, CarrierPrice>> = Object.freeze({
  // docs/research/carriers.md (2026-12-15): local $0.50/mo, inbound $0.0055/min, audio stream included.
  plivo: { name: 'Plivo', numberMonthly: 0.5, callMinute: 0.0055, speechIncluded: false },
  // docs/research/carriers.md (2026-12-15): local $1.15/mo, inbound $0.0085/min; ConversationRelay, the
  // carrier speech the Twilio path uses, $0.07/min (docs/research/voice-runtime-comparison.md, 2026-12-12).
  twilio: { name: 'Twilio', numberMonthly: 1.15, callMinute: 0.0785, speechIncluded: true },
  // docs/research/carriers.md (2026-12-15): local $0.50/mo, inbound $0.0066/min plus the stream $0.003/min.
  signalwire: {
    name: 'SignalWire',
    numberMonthly: 0.5,
    callMinute: 0.0096,
    speechIncluded: false,
  },
});

/** What Deepgram typically charges a minute of call for speech, on the carriers that use it. */
export const DEEPGRAM_PRICE = Object.freeze({
  name: 'Deepgram',
  // docs/research/voice-runtime-comparison.md §4.3 (2026-12-12): Nova-3 streaming, pay as you go.
  listenMinute: 0.0048,
  // Same table: Aura-2 at $0.030 per 1,000 characters, about 360 spoken characters a call-minute (estimate).
  speakMinute: 0.0108,
});

/** About what a minute of finished speech costs with each provider's default speech model (PANT-3532). */
export const SPEECH_MINUTE = Object.freeze({
  // ai.google.dev/gemini-api/docs/pricing (2026-12-25): Gemini 3.8 Flash TTS, $18 per million audio tokens from
  // 1 January 2027 ($9 until then), 25 tokens a second.
  google: 0.027,
  // developers.openai.com/api/docs/pricing (2026-12-25): gpt-4o-mini-tts, OpenAI's own estimate.
  openai: 0.015,
  // docs.x.ai/developers/pricing (2026-12-26): $15 per million characters, about 850 characters a spoken minute.
  xai: 0.013,
});

/** What Google typically charges a minute of a Gemini Live call, audio in and out. */
export const GEMINI_LIVE_PRICE = Object.freeze({
  name: 'Google',
  // docs/research/voice-runtime-comparison.md §3.7 (2026-12-12): $0.005/min audio in plus $0.018/min audio out.
  minute: 0.023,
});

/** What xAI charges a minute of a live voice call. */
export const XAI_LIVE_PRICE = Object.freeze({
  name: 'xAI',
  // docs.grok.com/developers/pricing (2026-12-26): "Speech to Speech (grok-voice-3.0)", $0.08 a minute.
  minute: 0.08,
});

/** Dollars as the wizard prints them: to the cent from ten cents up, otherwise to a hundredth of a cent. */
export function usd(value: number): string {
  if (value === 0) return '$0';
  return value >= 0.1 ? `$${value.toFixed(2)}` : `$${value.toFixed(4).replace(/0+$/, '')}`;
}

/** One carrier's typical prices in one line, for the carrier and number steps. */
export function carrierPriceLine(carrier: string): string | undefined {
  const price = CARRIER_PRICES[carrier];
  if (price === undefined) return undefined;
  const speech = price.speechIncluded
    ? 'speech included'
    : `plus ${DEEPGRAM_PRICE.name} for speech, about ${usd(DEEPGRAM_PRICE.listenMinute)} to ${usd(DEEPGRAM_PRICE.listenMinute + DEEPGRAM_PRICE.speakMinute)} a minute`;
  return `${price.name}: a US number is about ${usd(price.numberMonthly)} a month and calls about ${usd(price.callMinute)} a minute, ${speech}.`;
}

/** Deepgram's typical prices, said where its key is asked for. */
export function deepgramPriceLine(): string {
  return [
    `Deepgram costs about ${usd(DEEPGRAM_PRICE.listenMinute)} a minute of call to listen, and about`,
    `${usd(DEEPGRAM_PRICE.speakMinute)} a minute more when its voice speaks the replies (typical prices as of`,
    `${PRICES_AS_OF}; billed by Deepgram, not Cardea).`,
  ].join(' ');
}
