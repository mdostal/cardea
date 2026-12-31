// The application's adapter descriptors, one line each, and the static list the composition root
// builds the registry from (R0.14, B4.14). An adapter is added by importing it here and naming it in
// `ADAPTERS`: nothing is discovered on disk, loaded by path or named by the environment.
import type { AdapterDescriptor } from '@cardea/conversation';
import { bookingCalcomDescriptor } from './booking/calcom/descriptor.js';
import { bookingCalendlyDescriptor } from './booking/calendly/descriptor.js';
import { bookingGoogleDescriptor } from './booking/google/descriptor.js';
import { calendarCalcomDescriptor } from './calendar/calcom/descriptor.js';
import { calendarCaldavDescriptor } from './calendar/caldav/descriptor.js';
import { calendarCalendlyDescriptor } from './calendar/calendly/descriptor.js';
import { calendarGoogleDescriptor } from './calendar/google/descriptor.js';
import { calendarIcsFeedDescriptor } from './calendar/ics-feed/descriptor.js';
import { a2aChannelDescriptor } from './channel/a2a/descriptor.js';
import { discordChannelDescriptor } from './channel/discord/descriptor.js';
import { gmailDescriptor } from './channel/gmail/descriptor.js';
import { imapDescriptor } from './channel/imap/descriptor.js';
import { meetBrowserDescriptor } from './channel/meet-browser/descriptor.js';
import { MEET_BROWSER_ID } from './channel/meet-browser/settings.js';
import { meetHostedDescriptor } from './channel/meet-hosted/descriptor.js';
import { bandwidthDescriptor } from './channel/phone-bandwidth/descriptor.js';
import { plivoDescriptor } from './channel/phone-plivo/descriptor.js';
import { signalWireDescriptor } from './channel/phone-signalwire/descriptor.js';
import { sinchDescriptor } from './channel/phone-sinch/descriptor.js';
import { phoneSipDescriptor } from './channel/phone-sip/descriptor.js';
import { telnyxDescriptor } from './channel/phone-telnyx/descriptor.js';
import { phoneTwilioDescriptor } from './channel/phone-twilio/descriptor.js';
import { slackChannelDescriptor } from './channel/slack/descriptor.js';
import { telegramChannelDescriptor } from './channel/telegram/descriptor.js';
import { characterFlayrDescriptor } from './character/flayr.js';
import { characterLocalDescriptor } from './character/local.js';
import { contactsSinkGigRadar } from './contacts-sink/gigradar.js';
import { contactsSinkNone } from './contacts-sink/none.js';
import { contactsSinkRolodex } from './contacts-sink/rolodex.js';
import { crmGigRadar } from './crm/gigradar.js';
import { crmNone } from './crm/none.js';
import { contactCheckGigRadar } from './contact-check/gigradar.js';
import { contactCheckNone } from './contact-check/none.js';
import { googleEmbeddings } from './embeddings/google.js';
import { openaiEmbeddings } from './embeddings/openai.js';
import { openaiCompatibleEmbeddings } from './embeddings/openai-compatible.js';
import { digitaloceanDescriptor } from './host/digitalocean.js';
import { hetznerDescriptor } from './host/hetzner.js';
import { ionosDescriptor } from './host/ionos.js';
import { ovhDescriptor } from './host/ovh-us.js';
import { vultrDescriptor } from './host/vultr.js';
import { anthropicLlm } from './llm/anthropic.js';
import { googleLlm } from './llm/google.js';
import { openaiLlm } from './llm/openai.js';
import { openaiCompatibleLlm } from './llm/openai-compatible.js';
import { lookupHomepage } from './lookup/homepage.js';
import { lookupNone } from './lookup/none.js';
import { googleMeetTranscriptDescriptor } from './meeting-transcript/google-meet/index.js';
import { memoryBuiltin } from './memory/builtin/index.js';
import { memoryMcp } from './memory/mcp/index.js';
import { memoryMnemosyne } from './memory/mnemosyne/index.js';
import { circleback } from './notes-source/circleback.js';
import { numbersBandwidth } from './numbers/bandwidth/descriptor.js';
import { numbersPlivo } from './numbers/plivo/descriptor.js';
import { numbersSignalWire } from './numbers/signalwire/descriptor.js';
import { numbersSinch } from './numbers/sinch/descriptor.js';
import { numbersSipTrunk } from './numbers/sip-trunk/descriptor.js';
import { numbersTelnyx } from './numbers/telnyx/descriptor.js';
import { numbersTwilioDescriptor } from './numbers/twilio/descriptor.js';
import { bothOutreach, heyreach, instantly } from './outreach-check.js';
import { plivoAgentDescriptor } from './phone-agent/plivo/descriptor.js';
import { retellDescriptor } from './phone-agent/retell/descriptor.js';
import { roomSoundClipsDescriptor } from './room-sound/clips.js';
import { secretsLocal } from './secrets-local.js';
import { humanReview } from './send-approvals-human-review.js';
import { storageFolder } from './storage/folder.js';
import { storageLocal } from './storage/local.js';
import { storageRestic } from './storage/restic.js';
import { deepgramListener } from './stt/deepgram.js';
import { googleListener } from './stt/google-listener.js';
import { translationLlmDescriptor } from './translation/llm/descriptor.js';
import { cartesiaSpeech } from './tts/cartesia.js';
import { deepgramSpeech } from './tts/deepgram.js';
import { elevenlabsSpeech } from './tts/elevenlabs.js';
import { googleSpeech } from './tts/google.js';
import { openaiSpeech } from './tts/openai.js';
import { openaiCompatibleSpeech } from './tts/openai-compatible.js';
import { xaiSpeech } from './tts/xai.js';
import { carrierSpeechDescriptor } from './voice-runtime/carrier-speech/descriptor.js';
import { geminiLiveDescriptor } from './voice-runtime/gemini-live/descriptor.js';
import { livekitRuntimeDescriptor } from './voice-runtime/livekit/descriptor.js';
import { xaiLiveDescriptor } from './voice-runtime/xai-live/descriptor.js';

export { googleEmbeddings } from './embeddings/google.js';
export { openaiEmbeddings } from './embeddings/openai.js';
export { openaiCompatibleEmbeddings } from './embeddings/openai-compatible.js';
export { anthropicLlm } from './llm/anthropic.js';
export { googleLlm } from './llm/google.js';
export { openaiLlm } from './llm/openai.js';
export { openaiCompatibleLlm } from './llm/openai-compatible.js';
export { memoryBuiltin } from './memory/builtin/index.js';
export { memoryMcp } from './memory/mcp/index.js';
export { memoryMnemosyne } from './memory/mnemosyne/index.js';
export { storageFolder } from './storage/folder.js';
export { storageLocal } from './storage/local.js';
export { storageRestic } from './storage/restic.js';

/**
 * The phone channel as the list holds it: described, not wired. The composition root replaces it
 * with one wired to each receptionist's stored settings (core/main.ts).
 */
export const signalWireUnwired = signalWireDescriptor();
export const telnyxUnwired = telnyxDescriptor();
export const bandwidthUnwired = bandwidthDescriptor();
export const plivoUnwired = plivoDescriptor();
export const sinchUnwired = sinchDescriptor();
export const livekitUnwired = livekitRuntimeDescriptor();
export const phoneTwilioUnwired = phoneTwilioDescriptor();

/** The browser meeting bot as the list holds it: described, not wired to a receptionist's character voice. */
export const meetBrowserUnwired = meetBrowserDescriptor();
export {
  defaultMeetCamera,
  loadMeetCamera,
  loadMeetCameraConfig,
  type MeetCameraConfig,
  meetCameraFace,
} from './channel/meet-browser/camera.js';
export { openSignInView, type SignInView } from './channel/meet-browser/sign-in-view.js';
export { MEET_BROWSER_ID, meetBrowserDescriptor };

/** The hosted meeting bot as the list holds it: described, not wired, like the phone channel. */
export const meetHostedUnwired = meetHostedDescriptor();

/** The Retell phone agent as the list holds it: it publishes and removes, but serves no routes until wired. */
export const retellUnwired = retellDescriptor();

/** The agent hosted at Plivo (PANT-3647), held the same way as Retell's until wired. */
export const plivoAgentUnwired = plivoAgentDescriptor();

/**
 * Every adapter of this build, in the order `adapters list` shows them. `secrets.local`
 * is always in use; the others are used by a receptionist once they are chosen for it in setup or
 * settings. `memory.builtin` comes from the engine and keeps its records in the receptionist's own file.
 */
export const ADAPTERS: readonly AdapterDescriptor<string>[] = Object.freeze([
  secretsLocal,
  memoryBuiltin,
  memoryMcp,
  memoryMnemosyne,
  openaiLlm,
  anthropicLlm,
  googleLlm,
  openaiCompatibleLlm,
  googleEmbeddings,
  openaiEmbeddings,
  openaiCompatibleEmbeddings,
  deepgramListener,
  googleListener,
  openaiSpeech,
  xaiSpeech,
  googleSpeech,
  elevenlabsSpeech,
  deepgramSpeech,
  cartesiaSpeech,
  openaiCompatibleSpeech,
  numbersTwilioDescriptor(),
  numbersSignalWire,
  signalWireUnwired,
  numbersTelnyx,
  telnyxUnwired,
  numbersBandwidth,
  bandwidthUnwired,
  numbersPlivo,
  plivoUnwired,
  numbersSinch,
  sinchUnwired,
  phoneTwilioUnwired,
  numbersSipTrunk,
  phoneSipDescriptor(),
  carrierSpeechDescriptor,
  livekitUnwired,
  retellUnwired,
  plivoAgentUnwired,
  geminiLiveDescriptor,
  xaiLiveDescriptor,
  translationLlmDescriptor,
  roomSoundClipsDescriptor,
  circleback,
  instantly,
  heyreach,
  bothOutreach,
  humanReview,
  // Offered in this order (PANT-2744): the core calendars first (D49), then the ones that need no
  // sign-up, and Google last: it needs a Google Cloud client of the operator's own.
  calendarCalcomDescriptor(),
  calendarCalendlyDescriptor(),
  calendarIcsFeedDescriptor(),
  calendarCaldavDescriptor(),
  calendarGoogleDescriptor(),
  bookingCalcomDescriptor(),
  bookingCalendlyDescriptor(),
  bookingGoogleDescriptor(),
  meetBrowserUnwired,
  meetHostedUnwired,
  googleMeetTranscriptDescriptor(),
  slackChannelDescriptor(),
  gmailDescriptor,
  imapDescriptor,
  telegramChannelDescriptor(),
  discordChannelDescriptor(),
  a2aChannelDescriptor(),
  storageLocal,
  storageFolder,
  storageRestic,
  characterLocalDescriptor,
  characterFlayrDescriptor,
  contactsSinkNone,
  contactsSinkRolodex,
  contactsSinkGigRadar,
  crmNone,
  crmGigRadar,
  contactCheckNone,
  contactCheckGigRadar,
  lookupHomepage,
  lookupNone,
  ovhDescriptor,
  hetznerDescriptor,
  ionosDescriptor,
  vultrDescriptor,
  digitaloceanDescriptor,
]);

export { proveDisplay } from './channel/meet-browser/attach.js';
export { stableChrome } from './channel/meet-browser/chrome.js';
export { createDisplay, type DisplayChoice } from './channel/meet-browser/display.js';
export { installChrome } from './channel/meet-browser/install.js';
export { MeetBrowserSettingsSchema } from './channel/meet-browser/settings.js';
