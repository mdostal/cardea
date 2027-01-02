import type { AddressInfo } from 'node:net';
import type { ContactRef, LlmAdapter, Scope } from '@cardea/conversation';
import {
  type AdapterDescriptor,
  createRegistry,
  createResolver,
  type DoctorFinding,
  type Registry,
  type SttAdapter,
  type TtsAdapter,
} from '@cardea/conversation';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createHostedBots, type HostedBots } from '../adapters/channel/meet-hosted/bots.js';
import { meetHostedDescriptor } from '../adapters/channel/meet-hosted/descriptor.js';
import { bandwidthDescriptor } from '../adapters/channel/phone-bandwidth/descriptor.js';
import { PLIVO } from '../adapters/channel/phone-plivo/adapter.js';
import { plivoDescriptor } from '../adapters/channel/phone-plivo/descriptor.js';
import { signalWireDescriptor } from '../adapters/channel/phone-signalwire/descriptor.js';
import { sinchDescriptor } from '../adapters/channel/phone-sinch/descriptor.js';
import { telnyxDescriptor } from '../adapters/channel/phone-telnyx/descriptor.js';
import { phoneTwilioDescriptor } from '../adapters/channel/phone-twilio/descriptor.js';
import { type CallOwners, createCallOwners } from '../adapters/channel/phone-twilio/owners.js';
import {
  ADAPTERS,
  bandwidthUnwired,
  installChrome,
  livekitUnwired,
  meetBrowserDescriptor,
  meetBrowserUnwired,
  meetHostedUnwired,
  openSignInView,
  phoneTwilioUnwired,
  plivoAgentUnwired,
  plivoUnwired,
  retellUnwired,
  signalWireUnwired,
  sinchUnwired,
  telnyxUnwired,
} from '../adapters/index.js';
import { LLM_KEY_SECRET } from '../adapters/llm/descriptor-common.js';
import { googleLlm } from '../adapters/llm/google.js';
import { mnemosyneSpacesHere } from '../adapters/memory/mnemosyne/index.js';
import type { PlivoNumbers } from '../adapters/numbers/plivo/adapter.js';
import type { SinchNumbers } from '../adapters/numbers/sinch/adapter.js';
import { NUMBERS_TWILIO_ID, TWILIO_SECRET_NAMES } from '../adapters/numbers/twilio/descriptor.js';
import { plivoAgentDescriptor } from '../adapters/phone-agent/plivo/descriptor.js';
import { type PhoneAgentWire, retellDescriptor } from '../adapters/phone-agent/retell/descriptor.js';
import { roomSoundClips } from '../adapters/room-sound/clips.js';
import { openSecretBackend } from '../adapters/secret-backend.js';
import { googleListening, googleStt, THINKING_PAUSE_MS } from '../adapters/stt/google.js';
import { googleSpeech } from '../adapters/tts/google.js';
import { takesMedia } from '../adapters/voice-runtime/gemini-live/runtime.js';
import { liveRuntimeKind } from '../adapters/voice-runtime/live-runtimes.js';
import { livekitRuntimeDescriptor, speechKeyOf } from '../adapters/voice-runtime/livekit/descriptor.js';
import { liveKitMeetings } from '../adapters/voice-runtime/livekit/meeting.js';
import { phoneRooms, type TalkLeg } from '../adapters/voice-runtime/livekit/phone.js';
import { talkAssets } from '../adapters/voice-runtime/livekit/talk-server.js';
import { assistantPresence, pairedPresence } from '../assistants/presence.js';
import { triedVoice } from '../assistants/tried.js';
import { homepageReader } from '../booking/brief.js';
import { startDailyBrief } from '../brief/daily.js';
import { notesNotice } from '../calls/notes.js';
import { CAPABILITY_IDS } from '../capabilities.js';
import { respondingOf } from '../channels/autonomy.js';
import { createNoticeDispatcher, type NoticeDispatcher, onceStored } from '../channels/notices.js';
import type { CharacterVoice } from '../character/format.js';
import { LIVE_FACE_ID } from '../character/live-face/index.js';
import { followCharacterState } from '../character/states.js';
import { readInstalledCharacter } from '../character/store.js';
import {
  assistantVoiceChoose,
  assistantVoiceScope,
  isAssistantVoiceScope,
  meetingBotVoiceFrom,
  meetingBotVoiceOf,
  roleOfVoiceScope,
  withCharacterVoice,
  writeMeetingBotEnvFile,
} from '../character/voice.js';
import type { TriedAssistant } from '../contracts/channel.js';
import type { Crm } from '../contracts/crm.js';
import type { StreamingStt } from '../contracts/meeting.js';
import type { NotesSource } from '../contracts/notes-source.js';
import { ROOM_SOUND_CAPABILITY, type RoomSoundAdapter, type RoomSoundBed } from '../contracts/room-sound.js';
import { createApiPlugin } from '../control/api/plugin.js';
import { createEventStream } from '../control/events-stream/index.js';
import { allowedHostsFrom, registerGuards } from '../control/guards.js';
import { createMcpHttpPlugin } from '../control/mcp/http.js';
import { createOperatorUi } from '../control/ui/mount.js';
import { onCall } from '../dispatch/calls.js';
import { withDispatch } from '../dispatch/open.js';
import { CALL_TEXT } from '../dispatch/service.js';
import { startDispatchTicker } from '../dispatch/ticker.js';
import { type ConversationEventBus, createEventBus } from '../events/bus.js';
import { createLiveJournal, LIVE_JOURNAL_DEFAULTS, type LiveJournal } from '../events/journal.js';
import { askService } from '../home/ask-service.js';
import { installName, localAddress, openInstallsList } from '../home/installs-list.js';
import { removeRunFile, runningService, writeRunFile } from '../home/run-file.js';
import { createTokenReader, createTokenResolver, secretsPath } from '../home/token.js';
import { characterModelMount } from '../http/character-model.js';
import { type Listeners, startListeners } from '../http/listeners.js';
import { liveMediaMount } from '../http/live-media.js';
import { createPublicServer } from '../http/public.js';
import { recordingPlaybackMount } from '../http/recording-playback.js';
import { startNightlyStorageCopy } from '../lifecycle/storage-copy.js';
import { createLiveMedia } from '../live-media/index.js';
import type { InstallAuditKind } from '../log/audit.js';
import { createLogger, type Logger } from '../log/logger.js';
import { createProcessCaptureSource, pickCaptureSource } from '../meetings/capture/sources.js';
import { createNoteDelivery, type NoteDelivery } from '../meetings/companion/delivery.js';
import { noteSlackApi } from '../meetings/companion/slack-destination.js';
import { slackOperatorReplies } from '../meetings/companion/slack-replies.js';
import { storedHostedWiring } from '../meetings/hosted.js';
import { buildJoinerKinds, type JoinerKinds } from '../meetings/joiners.js';
import { harvestLine } from '../meetings/networking/live.js';
import { startNotesTo } from '../meetings/notes-to.js';
import type { MeetingRunnerClock } from '../meetings/runner.js';
import type { publicGet } from '../net/public-get.js';
import { dispatchSettings } from '../operations/dispatch-settings.js';
import { operations } from '../operations/index.js';
import { ownRunningService } from '../operations/interactive/setup-browser.js';
import type {
  AdapterServices,
  OperationServices,
  ReceptionistStatus,
  UiAuditKind,
  WizardServices,
} from '../operations/types.js';
import { addressCheckMount } from '../operator-address/check.js';
import { createOperatorHosts } from '../operator-address/hosts.js';
import { createOperatorAddressService, tailscaleHere } from '../operator-address/service.js';
import { settleOperatorCalls } from '../operator-call/store.js';
import { serveDiary } from '../outgoing/diary.js';
import { handOver } from '../outgoing/permit.js';
import { recoverSends } from '../outgoing/settle.js';
import { type AccountCalls, createAccountCalls } from '../phone/account-calls.js';
import { byNumber, calledNumber, clearBound, importLines, lines, routeOfCalled } from '../phone/lines.js';
import { meetingDialDoctorFindings, plivoMeetingDial } from '../phone/meeting-dial.js';
import { storedRecorders } from '../phone/recorders.js';
import { createPhoneSetup, type PhoneSetup } from '../phone/setup.js';
import { phoneDoctorFindings } from '../phone/setup-state.js';
import { PUBLIC_BASE_URL_KEY, readInstallSetting, speechRoleOf, storedPhoneWiring } from '../phone/stored.js';
import { startPhoneAgentRefresh } from '../phone-agent/refresh.js';
import { createPhoneAgentCalls } from '../phone-agent/service.js';
import { createPhoneAgentServices } from '../phone-agent/services.js';
import { releasesUrl } from '../project.js';
import { createRouteBindings } from '../public/binding.js';
import { createMount, type MountDeps, type RoutedAdapter } from '../public/mount.js';
import { publicRoutePath } from '../public/route-grammar.js';
import { createPublicAddress } from '../public-address/service.js';
import { certificateGate } from '../public-address/tls-gate.js';
import { type PushService, startPushService } from '../push/service.js';
import { readVapidKeys } from '../push/vapid.js';
import { playRecording } from '../recording/playback.js';
import { recordingDoctorFindings } from '../recording/reader.js';
import { createRepliesService } from '../replies/service.js';
import { openHoldMusic } from '../room-sound/clips.js';
import { writeWav } from '../room-sound/pcm.js';
import type { ScreenRoom } from '../screen/room.js';
import { saveAdapterKeys } from '../settings/adapter-keys.js';
import { DEFAULT_STORAGE_ADAPTER, installStorageChoice, openInstalledRegistry } from '../settings/install.js';
import { saveInstallModel } from '../settings/install-model.js';
import { systemStoreSettings } from '../settings/operator-address.js';
import { publicAddressStore } from '../settings/public-address.js';
import { meetingsOf, repliesExpireDaysOf, roomSoundOf, sellersOf, textLimitsOf } from '../settings/schema.js';
import {
  createSettingsChooser,
  createSettingsServices,
  keepOperatorName,
  readSettings,
  receptionistSettings,
  storedMailConnections,
} from '../settings/service.js';
import { heldNumbers, movedAway } from '../settings/standing.js';
import { createSetupChats } from '../setup-chat/service.js';
import { openReceptionistFile, readReceptionistFile } from '../store/receptionist-store.js';
import { type HomePath, parseSlug, type Slug } from '../store/slug.js';
import { openSystemStore, type SystemStore } from '../store/system-store.js';
import { claimReport, reportText, yesterday } from '../triage/report.js';
import type { Fetcher } from '../tunnel/check.js';
import { LINK_REMOVED, LINK_REMOVED_FIX, listenerAt, REMOVED_PROVIDER } from '../tunnel/port.js';
import { readTunnelStatus } from '../tunnel/status.js';
import { tailscaleFunnelProvider } from '../tunnel/tailscale-funnel.js';
import { type InstallWatch, watchNewInstall } from '../update/new-install.js';
import { meetingFacts } from '../update/quiet.js';
import { createUpdateServices } from '../update/services.js';
import { parseSource } from '../update/source.js';
import { localShell } from '../where/host.js';
import { addOrganisation } from '../where/new-home.js';
import { selfRestart } from '../where/self-restart.js';
import { createWhereServices } from '../where/services.js';
import { createSetupServices } from '../wizard/setup.js';
import { openAccountMemory } from './account-memory.js';
import {
  type AdapterCoreOptions,
  type ChooseAdapter,
  chooseAdapter,
  createAdapterServices,
  type HomeAccess,
  type HomeRuntime,
  homeAdapterFindings,
  openHomeAccess,
  secretHeld,
  withFixedSecrets,
} from './adapters.js';
import { agentChannelFindings, createAgentPeerServices, createAgentPeers } from './agent-peers.js';
import { createBookingServices } from './booking.js';
import { startBriefs } from './briefs.js';
import { createCalendarBusy } from './calendar-busy.js';
import { openCallImprover } from './call-improve.js';
import { openCallJudge } from './call-judge.js';
import { autoSendCallOnePagers } from './call-one-pager.js';
import { hasWaitingMemory, openCallerCards, startCardRetries } from './caller-cards.js';
import { phoneCallsAtOnce } from './calls-at-once.js';
import { bookingNoticeFindings, createChannelsServices } from './channels-services.js';
import { startComparisons } from './comparisons.js';
import type { ConnectedChannelView } from './connected-channels.js';
import { type ConnectedSide, channelAwareResolve, createConnectedSide } from './connected-side.js';
import { contactCheckIn, contactCheckPerCall } from './contact-check.js';
import { createContactLinksServices } from './contact-links.js';
import { openContactsSink } from './contacts-sink.js';
import { hasSomethingToExpire, openDataHandling, type RetentionSchedule, startRetention } from './data-handling.js';
import { deskService } from './desk.js';
import { installDiary } from './diary.js';
import { type AdapterFinding, runDoctor } from './doctor.js';
import { startFindIndex } from './find-index.js';
import { approvedReply, workHumanReview } from './human-review.js';
import {
  closeCoreStores,
  coreServices,
  createCallRecordsService,
  isInitialised,
  notInitialised,
  prepareInstance,
  publicKnowledge,
  publicKnowledgeFindings,
} from './init.js';
import { openInstallStorage } from './install-storage.js';
import { openKnowledge } from './knowledge.js';
import { linkedinService } from './linkedin.js';
import { type ListenConfig, resolveListenConfig, withDefaultPublicListener } from './listen-config.js';
import { createLiveRemoval } from './live-removal.js';
import { createLiveSide, type LiveSide } from './live-side.js';
import { lookupOf } from './lookup.js';
import { meetCameraOf } from './meet-camera.js';
import { meetingContacts } from './meeting-contacts.js';
import { meetingDoctor } from './meeting-doctor.js';
import { createReadiness, readinessDoctorFindings } from './meeting-readiness.js';
import { startTranscriptWatch } from './meeting-transcripts.js';
import { calendarDoctorFindings, createMeetingsServices, joinerDoctorFindings } from './meetings.js';
import { createMeetingCaptureServices } from './meetings-capture.js';
import { createMeetingChatServices } from './meetings-chat.js';
import { createMeetingFallbackServices } from './meetings-fallback.js';
import { createLiveMeetings } from './meetings-live.js';
import { createLiveMemory } from './memory.js';
import { startNotetakerWatch } from './notetaker-watch.js';
import { createOperatorCallSide } from './operator-call.js';
import { openOwnModel } from './own-model.js';
import { createPairingSide } from './pairing-side.js';
import { phoneAgentReceptionist } from './phone-agent-wiring.js';
import type { StoredSettingsAccess } from './receptionist-runtime.js';
import { readRecordingWords } from './recording-words.js';
import { collectRecordings, localRecordingsOf, startRecordingsCollection } from './recordings.js';
import { scopeFor } from './scopes.js';
import type { MemoryProbe } from './seat-memory.js';
import { channelFindings } from './service-view.js';
import { loadSignUpChoice } from './sign-up-choice.js';
import { runStartHooks, type StartHook, type StartHookContext, startHooks } from './start-hooks.js';
import { chromeWarnings } from './start-warnings.js';
import { receptionistStatus } from './status.js';
import { createStorageServices } from './storage-services.js';
import { createStoredTalk } from './stored-talk.js';
import { createStoredTry } from './stored-try.js';
import {
  openStoredVoice,
  storedPairSpeech,
  storedVoiceHeardBy,
  storedVoiceHook,
  storedVoiceSettings,
  type VoiceOptions,
  voiceMissing,
} from './stored-voice.js';
import { createTalkGoogle, type TalkGoogleDeps } from './talk-google.js';
import { talkVoiceRoute } from './talk-route.js';
import { readThinking } from './thinking.js';
import { rotateOperatorToken } from './token.js';
import { startValue } from './value.js';
import { version } from './version.js';
import { resolveVoicePorts } from './voice-ports.js';
import { openAccountVoices, openSampleSpeaker, openTalkVoice } from './voice-sample.js';
import { createYourCalendars } from './your-calendars.js';

type Env = Record<string, string | undefined>;

export interface StartServiceOptions {
  /** The instance home; it must already hold an instance (`cardea init`). */
  home: HomePath;
  /**
   * Where `CARDEA_HOST`, `CARDEA_PORT`, `CARDEA_PUBLIC_PORT`, `CARDEA_PUBLIC_HOST` and the voice ports
   * (`CARDEA_VOICE_PORT_BASE`, `CARDEA_VOICE_LINK_PORT`) are read from.
   */
  env?: Env;
  logger?: Logger;
  /** Test seam: listen here instead of where the environment says (port 0 is an ephemeral port). */
  config?: ListenConfig;
  /** Test seam: serve the operator UI from this directory instead of `apps/operator-ui/dist`. */
  uiDist?: string;
  /** Test seam: the adapter mechanism to read route templates from and resolve handlers with. */
  mechanism?: AdapterMechanism;
  /** Test seam: the start hooks to run instead of the static `startHooks` list. */
  hooks?: readonly StartHook[];
  voice?: VoiceOptions;
  /** Test seam: the clock meetings are read, joined and limited by. */
  meetingsClock?: MeetingRunnerClock;
  /** Test seam: the memory of the machine, read before a meeting is joined in a browser. */
  memory?: MemoryProbe;
  /** Test seam: how often the connected channels read the settings again; 0 turns the poll off. */
  channelsPollMs?: number;
  /** Test seam: how web pushes reach the push service (the fake push service of the phone path e2e). */
  pushFetch?: typeof fetch;
  /** Test seam: how keys typed in the browser are checked with their provider (PANT-3412). */
  keyCheckFetch?: typeof fetch;
  /** Test seam: how the default lookup reads a homepage (s24-research), in place of the network: the fake fetcher. */
  lookupGet?: typeof publicGet;
  /** Test seam: the Talk page's voice legs, as if each named receptionist's local voice ran (PANT-3415). */
  talkVoice?: TalkVoiceSeam;
  /** Test seam: the listener and the voice of the Talk page's conversations on a Google key (PANT-3420). */
  talkGoogle?: Pick<TalkGoogleDeps, 'listening' | 'speech'>;
  /**
   * Restarts this process on the program the installer put in its place; given, the service watches for
   * one and calls it once nothing is live (PANT-3605). Only the process owner (`cardea start`) gives it.
   */
  restartForUpdate?: () => Promise<void>;
}

/** A stand-in for the local voice pair the Talk page talks to: which receptionists have it, and a new leg. */
export interface TalkVoiceSeam {
  ready: readonly string[];
  leg(slug: string, trying?: TriedAssistant): TalkLeg | undefined;
  /** The pair's speech-to-text alone, for speaking into a text box (PANT-3517). */
  listening?(slug: string): Promise<StreamingStt | undefined>;
}

/** The running service: where it listens, what it loaded, and how to stop it. */
export interface StartedService {
  /** The address of the operator listener, as bound. */
  readonly operatorUrl: string;
  /** The address of the public listener; absent while it is off. */
  readonly publicUrl?: string;
  /** Every receptionist as it loaded at startup: ready, or blocked with the reason. */
  readonly receptionists: readonly ReceptionistStatus[];
  /** The slugs of the ready receptionists whose settings name an adapter with public routes (a phone channel). */
  readonly answering: readonly string[];
  /** What `start` warns about: a receptionist that joins meetings by browser with no Chrome found. */
  readonly warnings: readonly string[];
  readonly listeners: Listeners;
  /** The process's conversation event bus and live journal; the event stream follows them. */
  readonly events: { readonly bus: ConversationEventBus; readonly journal: LiveJournal };
  /** The call screen's room on that bus (s24-rehearsal drives its steps with stand-in models). */
  readonly screen: Pick<ScreenRoom, 'gate' | 'wall' | 'spend' | 'access' | 'attachAsk'>;
  /** Every ready receptionist's connected text channels as they stand now. */
  channels(): { slug: string; channels: ConnectedChannelView[] }[];
  close(): Promise<void>;
}

/** Operator listener addresses that 127.0.0.1 reaches, so the list of Cardeas on this computer may name it. */
const LISTED_HOSTS = new Set(['127.0.0.1', 'localhost', '0.0.0.0', '::']);

function urlOf(server: FastifyInstance): string {
  const { address, port, family } = server.server.address() as AddressInfo;
  return `http://${family === 'IPv6' ? `[${address}]` : address}:${port}`;
}

/** A bind that failed because the port is taken, as a message that names the fix; anything else unchanged. */
function bindError(error: unknown): unknown {
  const { code, address, port } = error as { code?: unknown; address?: unknown; port?: unknown };
  if (code !== 'EADDRINUSE') return error;
  return new Error(
    `Cardea did not start: port ${String(port)} on ${String(address)} is already in use (EADDRINUSE). ` +
      'Stop the service that holds it, or set CARDEA_PORT (CARDEA_PUBLIC_PORT for the public listener) to a free port.',
    { cause: error },
  );
}

/** Writes an install-level `system_audit` row of `kind`. */
async function recordAudit(home: HomePath, kind: InstallAuditKind): Promise<void> {
  const registry = await openSystemStore(home);
  try {
    await registry.recordInstallAudit(kind);
  } finally {
    await registry.close();
  }
}

/** Writes the `system_audit` row of a browser-session change (ui-auth-session). */
export function recordUiAudit(home: HomePath, kind: UiAuditKind): Promise<void> {
  return recordAudit(home, kind);
}

async function linkedinPolicy(store: import('../store/sqlite.js').Store) {
  const { document } = await readSettings(store);
  const settings = sellersOf(document);
  return {
    expireDays: repliesExpireDaysOf(document),
    sellers: {
      signs: settings.signs,
      keepLimit: settings.keep_limit,
      handling: settings.handling,
      ...(settings.standing_offer ? { standingOffer: settings.standing_offer } : {}),
    },
  };
}

/** A call to one number: the account that holds it brings the channel and its keys, the target everything else. */
interface RoutedLine {
  account: Slug;
  target: Slug;
  channel: string;
  number: string;
  route: string;
}
/** Per open home: the numbers that ring somebody other than by their account's own settings, by scope id. */
const routesByRuntime = new WeakMap<HomeRuntime, Map<string, RoutedLine>>();

/** Points the numbers of the install at its public address: all of them, or those the phone company did not take yet. */
async function repointNumbers(home: HomePath, phone: PhoneSetup, which: 'all' | 'unconnected') {
  let connected = 0;
  let refused = 0;
  for (const line of await lines(home)) {
    if (which === 'unconnected' && line.bound === 1) continue;
    if (await phone.point(home, line.number)) connected += 1;
    else refused += 1;
  }
  return { connected, refused };
}

/** How long a command waits for the running service to send an approved mail (PANT-2940). */
const SEND_ANSWER_MS = 60_000;

const readinessWith = (mechanism: Pick<AdapterMechanism, 'joinerKinds'>) =>
  createReadiness({ kinds: mechanism.joinerKinds, publicKnowledge });

/**
 * Every core function the operations layer calls, for the CLI and the running service alike; `env` is
 * what `doctor` checks the listener settings against. `startService` passes its own adapter mechanism.
 */
export function instanceServices(
  env: NodeJS.ProcessEnv,
  mechanism: AdapterMechanism = createAdapterMechanism(),
  logger?: Pick<Logger, 'warn'>,
): OperationServices {
  // The settings services check an adapter choice against this mechanism's registry.
  const settingsServices = createSettingsServices({ registry: mechanism.registry });
  const { showSettings, setSetting, setAdapter, showInstallSettings, setInstallSetting } = settingsServices;
  const { showAnswerRules, previewAnswerRules, setAnswerRules, previewAccountRules, setAccountRules } =
    settingsServices;
  const { showForwardTargets, setForwardTargets, setAnswersFor } = settingsServices;
  // The phone path's staged effects: the number found or bought is written into the receptionist's
  // own adapter settings, through the same audited change every other settings change takes.
  const phone = createPhoneSetup({
    facts: async (home, slug) => (await publicKnowledge(home, slug)).list(),
    open: mechanism.open,
    async patchAdapter(home, { slug, capability, patch }, by) {
      const chooser = createSettingsChooser(home);
      let current: Awaited<ReturnType<typeof chooser.choose>>;
      try {
        current = await chooser.choose(slug, capability);
      } finally {
        await chooser.close();
      }
      if (current === null || current === undefined) {
        throw new Error(`${slug} has no ${capability} adapter to store this in.`);
      }
      const settings = { ...((current.settings ?? {}) as Record<string, unknown>), ...patch };
      const result = await setAdapter(home, { slug, capability, adapter: current.adapterId, settings }, by);
      if (!result.ok) throw new Error(result.reason);
    },
    async setInstall(home, key, value, by) {
      const store = await openSystemStore(home);
      try {
        await store.setInstallSetting(key, value, { surface: by.via });
      } finally {
        await store.close();
      }
    },
  });
  // Where Cardea runs: this machine's user service, a move over SSH, the local model's check call.
  const where = createWhereServices({
    open: mechanism.open,
    adapters: mechanism.registry,
    env,
    version,
    install: {
      holdsKey: (home, key) => secretHeld(home, env, key),
      repoint: (home) => repointNumbers(home, phone, 'all'),
    },
    // A home that takes its releases from a folder finds the installers of a release there too.
    async releaseFolder(home) {
      const spec = parseSource((await update.settings(home)).source);
      return spec.kind === 'folder' ? spec.path : undefined;
    },
    async releasesUrl(home) {
      const spec = parseSource((await update.settings(home)).source);
      return spec.kind === 'github' ? releasesUrl(spec.repo) : undefined;
    },
  });
  // The public https address of the phone company's calls, and the DNS record it needs (PANT-2886).
  const publicAddress = createPublicAddress({
    store: publicAddressStore,
    server: () => where.server(),
    repoint: (home, which) => repointNumbers(home, phone, which),
    fixed: async (home) => tailscaleFunnelProvider(await tailscaleHere(home, env)),
    listener(home) {
      const url = runningService(home)?.publicUrl;
      return url === undefined ? undefined : listenerAt(url);
    },
    ...(mechanism.addressFetch === undefined ? {} : { fetcher: mechanism.addressFetch }),
  });
  // Cardea checking for, verifying and installing its own releases (PANT-3318).
  const update = createUpdateServices({ version, env });
  // The trusted https address a phone reaches the operator listener on (D92).
  const operatorAddress = createOperatorAddressService({
    store: systemStoreSettings,
    env,
    onSignInUrl: (url) => process.stderr.write(`Sign in to Tailscale at ${url}\n`),
  });
  const setup = createSetupServices({
    registry: mechanism.registry,
    open: mechanism.open,
    phone,
    where,
    operatorAddress,
    mnemosyneSpaces: () => mnemosyneSpacesHere(env),
  });
  return {
    ...coreServices,
    // Setting up by chat (PANT-3394): what lasts of it is in the registry, so any process of this home can hold it.
    setupChat: createSetupChats({
      registry: mechanism.registry,
      env,
      warn: (error, message) => logger?.warn({ err: error }, message),
    }),
    receptionistStatus,
    rotateOperatorToken,
    ...setup,
    where,
    update,
    operatorAddress,
    publicAddress,
    async finishPhoneSetup(home, slug, by) {
      const outcome = await phone.finish(home, slug, by);
      if (outcome.state === 'none') return { ok: false, reason: outcome.lines.join(' ') };
      return {
        ok: true,
        receptionist: slug,
        state: outcome.state,
        lines:
          outcome.state === 'pending'
            ? [...outcome.lines, `phone: pending (${outcome.reason ?? 'not finished'}).`]
            : outcome.lines,
      };
    },
    phoneNumbers: {
      search: (home, slug, query) => phone.search(home, slug, query),
      async buy(home, slug, wanted, by) {
        const { e164 } = await phone.line(home, slug);
        if (e164 === undefined || e164 === wanted.e164) return phone.buy(home, slug, wanted, by);
        const known = await byNumber(home, wanted.e164);
        if (known?.target === slug) return { e164: wanted.e164, how: 'kept' };
        const offer = await phone.offer(home, slug, wanted.country, wanted.e164);
        const { how } = await phone.additional(home, slug, wanted.e164, offer);
        const price = how === 'bought' ? offer?.monthlyPrice : undefined;
        return { e164: wanted.e164, how, ...(price === undefined ? {} : { monthlyPrice: { ...price } }) };
      },
      bind: (home, slug) => phone.bind(home, slug),
      nameLookup: (home, e164, on) => phone.nameLookup(home, e164, on),
      fallback: (home, e164, url) => phone.fallback(home, e164, url),
    },
    existingNumbers: {
      line: (home, slug) => phone.line(home, slug),
      carrierOwns: (home, slug, e164) => phone.carrierOwns(home, slug, e164),
    },
    chooseBooking: (home, request) => setup.settingsWizard(home, request),
    dropGoogle: (home, { slug, capability }, by) => setAdapter(home, { slug, capability, adapter: null }, by),
    phoneLine: {
      additional: (home, slug, e164, offer) => phone.additional(home, slug, e164, offer),
      point: (home, e164) => phone.point(home, e164),
      choose: (home, request) => setup.settingsWizard(home, request),
      asked: (home, slug) => phone.asked(home, slug),
      look: (home, slug, query) => phone.look(home, slug, query),
      offer: (home, slug, country, e164) => phone.offer(home, slug, country, e164),
      line: (home, slug) => phone.line(home, slug),
      finish: (home, slug, by, intent) => phone.finish(home, slug, by, intent),
      ...selfRestart(localShell(env)),
    },
    tunnelStatus: readTunnelStatus,
    knowledge: (home, slug) => openKnowledge(mechanism, home, slug),
    dataHandling: (home, slug) => openDataHandling(mechanism, home, slug),
    // Streams a call's audio from the carrier with the stored key (s7-recording-playback).
    recordingPlayback: (home, slug, callId, playOpts) =>
      playRecording(
        {
          callRecords: coreServices.callRecords,
          local: (h, s) => localRecordingsOf(h, s),
          async recorder(h, s, channelId) {
            const runtime = mechanism.open(h);
            try {
              return {
                recorder: (await storedRecorders({ home: h, slug: s, runtime, registry: mechanism.registry }))(
                  channelId,
                ),
                close: () => runtime.close(),
              };
            } catch (error) {
              await runtime.close();
              throw error;
            }
          },
        },
        home,
        slug,
        callId,
        playOpts,
      ),
    contactsSink: (home, slug) => openContactsSink(mechanism, home, slug),
    accountMemory: (home, slug) => openAccountMemory(mechanism, home, slug),
    callerCards: (home, slug) => openCallerCards(mechanism, home, slug),
    speech: (home, slug, adapterId, settings) => openSampleSpeaker(mechanism, home, slug, adapterId, settings),
    speechVoices: (home, slug, adapterId) => openAccountVoices(mechanism, home, slug, adapterId),
    callJudge: (home, slug) => openCallJudge(mechanism, home, slug, logger),
    ownModel: (home, slug) => openOwnModel(mechanism, home, slug),
    thinking: (home, slug) => readThinking(mechanism, home, slug),
    recordingWords: readRecordingWords,
    callImprover: (home, slug, scored) => openCallImprover(mechanism, home, slug, scored, logger),
    ...mechanism.services,
    showSettings,
    setSetting,
    setAdapter,
    showInstallSettings,
    setInstallSetting,
    showForwardTargets,
    setForwardTargets,
    setAnswersFor,
    showAnswerRules,
    previewAnswerRules,
    setAnswerRules,
    previewAccountRules,
    setAccountRules,
    // Without the running side: a change here is read by the running service within seconds.
    channels: createChannelsServices({
      registry: mechanism.registry,
      settings: settingsServices,
      open: (home) => mechanism.open(home),
    }),
    contactLinks: createContactLinksServices({ registry: mechanism.registry }),
    storage: createStorageServices({ env }),
    agentPeers: createAgentPeerServices(),
    phoneAgent: createPhoneAgentServices({ open: (home) => mechanism.open(home) }),
    // Without the running side: joining and leaving are asked of the running service.
    meetings: createMeetingsServices({
      registry: mechanism.registry,
      settings: settingsServices,
      kinds: mechanism.joinerKinds,
      open: (home) => mechanism.open(home),
      readiness: readinessWith(mechanism),
    }),
    yourCalendars: createYourCalendars({
      registry: mechanism.registry,
      open: (home) => mechanism.open(home),
      kinds: mechanism.joinerKinds,
      settings: settingsServices,
    }),
    meetingChat: createMeetingChatServices(),
    meetingCapture: createMeetingCaptureServices(),
    meetingFallback: createMeetingFallbackServices(),
    meetingContacts: meetingContacts(mechanism),
    calendarBusy: createCalendarBusy({ open: (home) => mechanism.open(home) }),
    booking: createBookingServices({
      open: (home) => mechanism.open(home),
    }),
    linkedin: linkedinService(mechanism, linkedinPolicy),
    desk: deskService(mechanism, linkedinService(mechanism, linkedinPolicy)),
    replies: createRepliesService({
      deliver: async () => {
        throw new Error('The receptionist service must be running to send an approved reply.');
      },
      mailConnections: storedMailConnections,
      // An approved reply is sent by the running service, which has the connections (PANT-2940, s46-gate).
      async forward(home, slug, id, text, seen) {
        const input = {
          slug,
          id,
          ...(text === undefined ? {} : { text }),
          ...(seen === undefined ? {} : { seen }),
        };
        const answer = await askService(home, 'replies.approve', input, SEND_ANSWER_MS);
        return answer === undefined ? undefined : answer.ok ? { ok: true } : answer;
      },
    }),
    // A CLI process holds no mail connection: it asks the running service to draft what waits (PANT-2939).
    dispatch: {
      async nudge(home, slug) {
        const answer = await askService(home, 'dispatch.work', { slug }, SEND_ANSWER_MS);
        return answer?.ok === true;
      },
      contactCheck: contactCheckPerCall((home) => mechanism.open(home)),
    },
    recordUiAudit,
    meetingDoctor: (home, slug) => meetingDoctor(home, slug, mechanism),
    setupChrome: installChrome,
    async doctor(home: HomePath, probeModel?: boolean): Promise<DoctorFinding[]> {
      const findings = await runDoctor({ home, env });
      // An uninitialised home has no receptionists; the instance checks already say to run init.
      if (!isInitialised(home)) return findings;
      try {
        const adapters = await mechanism.doctor(home, probeModel);
        for (const { receptionist, adapter, level, message, fix } of adapters) {
          // Most adapter messages already start with the adapter id; name it once.
          const text = message.startsWith(`${adapter}:`)
            ? `${receptionist} ${message}`
            : `${receptionist} ${adapter}: ${message}`;
          findings.push(fix === undefined ? { level, message: text } : { level, message: text, fix });
        }
        // A receptionist that could take a call with its recording question unanswered is a failure.
        findings.push(...(await recordingDoctorFindings(home)));
        // A phone path whose number was never found, bought or bound cannot take a call.
        findings.push(...(await phoneDoctorFindings(home)));
        // An install from before 0.1.3 that is still set to the changing link has no way in (D264).
        if ((await readTunnelStatus(home)).provider === REMOVED_PROVIDER) {
          findings.push({ level: 'fail', message: LINK_REMOVED, fix: LINK_REMOVED_FIX });
        }
        // The operator address, and whether the nonce check still passes through it.
        findings.push(...(await operatorAddress.doctor(home)));
        // Dialling into meetings needs the number and its carrier account; a note says which is missing.
        findings.push(
          ...(await meetingDialDoctorFindings(home, (slug, secret) =>
            secretHeld(home, env, { slug, adapterId: NUMBERS_TWILIO_ID, name: TWILIO_SECRET_NAMES[secret] }),
          )),
        );
        // A calendar that cannot be read hides new, moved and cancelled meetings.
        findings.push(...(await calendarDoctorFindings(home)));
        // A way into meetings that runs beside Cardea has to be there before a meeting starts.
        findings.push(
          ...(await joinerDoctorFindings(home, {
            registry: mechanism.registry,
            kinds: mechanism.joinerKinds,
            open: (h) => mechanism.open(h),
          })),
        );
        // What a receptionist lacks for a meeting is told before the meeting, and here (PANT-3284).
        findings.push(
          ...(await readinessDoctorFindings(
            home,
            (
              await coreServices.listReceptionists(home)
            )
              .filter(({ state }) => state === 'ready')
              .map(({ slug }) => slug),
            readinessWith(mechanism),
          )),
        );
        // Other agents reach a receptionist at the public address only, with a token.
        findings.push(...(await agentChannelFindings(home)));
        // Public knowledge is a copy of the entries; one that differs is dropped when it is read.
        findings.push(...(await publicKnowledgeFindings(home)));
      } catch (error) {
        findings.push({
          level: 'fail',
          message: `The adapter checks could not run: ${error instanceof Error ? error.message : String(error)}`,
          fix: 'Fix the cause named above and run cardea doctor again.',
        });
      }
      return findings;
    },
  };
}

/**
 * A public server over one mount, not yet listening: the same server and the same mount
 * `startService` uses, for a caller that holds its own binding and instance (the development phone
 * launcher). It lives here because the composition root is the only module that builds the mount.
 */
export function mountedPublicServer(deps: MountDeps): FastifyInstance {
  return createPublicServer({ mount: createMount(deps) });
}

/** Every registered adapter that declares at least one route, as the public mount reads it. */
export function routedAdapters(registry: Registry): RoutedAdapter[] {
  return registry.capabilities.flatMap((capability) =>
    registry
      .byCapability(capability)
      .filter((adapter) => (adapter.routes?.length ?? 0) > 0)
      .map((adapter) => ({ adapterId: adapter.id, capability, routes: adapter.routes ?? [] })),
  );
}

/**
 * The composition root of the service. It refuses a home that holds no instance, loads every
 * receptionist (one that cannot open is reported as blocked and the rest still start), starts the
 * listeners and then the start hooks. Trust rules: the operator listener binds loopback unless
 * `CARDEA_HOST` says otherwise; the public listener is off unless `CARDEA_PUBLIC_PORT` is set and
 * at least one registered adapter declares routes, and turning it on is written to `system_audit`
 * before any socket opens; the operator token reaches the listener only through the token reader,
 * which reads the secrets file on demand; the status route gets the receptionists through a
 * function that reads the registry on every request; and this is the only place that hands `mount`
 * to the public server. The mount gets the route templates, a binding lookup and a function that
 * asks the resolver on every request; it never gets the registry, the resolver or a store.
 */
export async function startService(opts: StartServiceOptions): Promise<StartedService> {
  const { home } = opts;
  if (!isInitialised(home)) throw new Error(notInitialised(home));
  // The setup guides the browser shows link to the install's own sign-up pages, if it chose any (PANT-3528).
  await loadSignUpChoice(home);
  const env = opts.env ?? process.env;
  const requested = opts.config ?? resolveListenConfig(env);
  // Refused here, before anything listens, like a bad listener port; the voice hook uses them later.
  const voicePorts = resolveVoicePorts(env);
  const logger = opts.logger ?? createLogger();
  const mechanism = opts.mechanism ?? createAdapterMechanism({ env, logger });

  const receptionists = await receptionistStatus(home);

  // The public listener serves adapter routes and nothing else, so without one it stays off. It
  // turns on by itself, on loopback, when a ready receptionist's settings name an adapter that
  // declares routes (a phone channel): the setup wizard chose that, so no variable has to be set.
  const routed = routedAdapters(mechanism.registry);
  let config = requested;
  if (requested.public !== undefined && routed.length === 0) {
    logger.info('public listener not started: no adapter declares routes');
    config = { operator: requested.operator };
  }
  const answering = routed.length === 0 ? [] : await usingRoutedAdapter(mechanism, home, receptionists, routed);
  const warnings = await chromeWarnings(home, receptionists);
  for (const warning of warnings) logger.warn(warning);
  if (requested.public === undefined && routed.length > 0) {
    if (answering.length > 0) {
      config = withDefaultPublicListener(requested, env);
    } else {
      logger.info('public listener not started: no receptionist uses an adapter that declares routes');
    }
  }
  // The event stream (ui-sse-stream) follows this process's bus: live sessions from the journal,
  // finished calls from the receptionist's own file. It is mounted on the operator listener only.
  const clock = { now: () => Date.now() };
  const hold = Number(env.CARDEA_EXPRESSION_MS);
  const bus = createEventBus({
    clock,
    characterHoldMs: Number.isInteger(hold) && hold >= 100 && hold <= 10000 ? hold : 1200,
  });
  const journal = createLiveJournal(bus, { ...LIVE_JOURNAL_DEFAULTS, clock });
  // The meeting camera's latest copy per conversation, in memory, for the operator's live view only.
  const media = createLiveMedia({ bus, clock });
  // The same bus and journal go to the receptionists that take calls here, so their conversations
  // are what the stream, the live list and the operator's live operations show and act on.
  // Every notice to the operator goes through the dispatcher made below, once the channels exist.
  let notices: NoticeDispatcher | undefined;
  const pairing = createPairingSide({
    home,
    clock,
    async enabled(slug) {
      const { document } = await readReceptionistFile(home, slug, readSettings);
      return document.identity?.self_pairing === true;
    },
    notify: async (slug, text) => notices?.tell(slug, text),
    warn: (slug, error, message) => logger.warn({ err: error, receptionist: slug }, message),
  });
  // The push service starts further down; a call only asks for a handover once it is running.
  let pushing: PushService | undefined;
  let noteDelivery: NoteDelivery | undefined;
  // The call screen's default lookup reads homepages through the network, or the fake fetcher a test hands in.
  const lookupCompany = opts.lookupGet === undefined ? undefined : homepageReader(opts.lookupGet);
  const live = createLiveSide({
    bus,
    journal,
    pairing,
    // A held request reaches the operator's channels and, where it is on, a push (PANT-3416).
    bookingRequested: (slug, request) => {
      void pushing?.notifier.notify('request', request.id, slug);
      return notices?.bookingRequested(slug, request);
    },
    handover: (slug) => pushing?.handover(slug),
    missed: (slug, callId) => void pushing?.notifier.notify('missed', callId, slug),
    // The caller hears the truth and leaves a message; the operator hears why nobody's phone rang (PANT-4256).
    noLine: (slug) =>
      void notices
        ?.tell(
          slug,
          'A caller could not be put through to you: your phone account had no call left to ring you with. A meeting joined by phone takes one too. They are asked for a message.',
        )
        .catch((error: unknown) => logger.warn({ err: error, receptionist: slug }, 'a full phone line was not told')),
    media,
    operatorCall: () => operatorCalls,
  });
  // One adapter mechanism for the process: the public mount and the operations the UI calls share it.
  let runtime: HomeRuntime | undefined;
  const openedHome = (): HomeRuntime => {
    runtime ??= mechanism.open(home, live);
    return runtime;
  };
  // The calls Cardea places to the operator's own confirmed number (PANT-3665). What the last run left open is over
  // and is never placed again.
  await settleOperatorCalls(home, Date.now());
  const operatorCalls = createOperatorCallSide({
    home,
    runtime: openedHome,
    mechanism,
    logger,
  });
  // The typed test conversations of the Talk page, on the stored receptionists and the same live side.
  const voiceReady = new Set<string>(opts.talkVoice?.ready ?? []);
  // Without a local voice pair, the Talk page's voice runs on the receptionist's Google key (PANT-3420).
  const talkGoogle =
    mechanism.stored === undefined
      ? undefined
      : createTalkGoogle({
          home,
          runtime: openedHome,
          registry: mechanism.registry,
          settings: mechanism.stored,
          live,
          openVoice: (slug, voice) => openTalkVoice(mechanism, home, slug, voice),
          warn: (slug, error, message) => logger.warn({ err: error, receptionist: slug }, message),
          ...opts.talkGoogle,
        });
  // Which of the two holds a conversation, so the voice chosen for the assistant is the one heard (PANT-3532).
  const voiceRoute = (slug: Slug, voice?: CharacterVoice) =>
    talkVoiceRoute(
      {
        pairRuns: (one) => voiceReady.has(one),
        pairSpeech: async (one) =>
          mechanism.stored === undefined
            ? undefined
            : storedPairSpeech({
                home,
                slug: one,
                runtime: openedHome(),
                registry: mechanism.registry,
                settings: mechanism.stored,
              }),
        ...(talkGoogle === undefined ? {} : { google: talkGoogle }),
        storedVoice: async (one) => (await pairedPresence(home, one))?.voice,
      },
      slug,
      voice,
    );
  const talk =
    mechanism.stored === undefined
      ? undefined
      : createStoredTalk({
          voiceReady,
          voiceRoute,
          ...(talkGoogle === undefined ? {} : { googleReady: talkGoogle.ready }),
          voiceMissing: (slug) =>
            voiceMissing({
              home,
              slug,
              runtime: openedHome(),
              registry: mechanism.registry,
              settings: mechanism.stored as NonNullable<typeof mechanism.stored>,
            }),
          localHeardBy: (slug) =>
            storedVoiceHeardBy({
              home,
              slug,
              runtime: openedHome(),
              registry: mechanism.registry,
              settings: mechanism.stored as NonNullable<typeof mechanism.stored>,
            }),
          runtime: openedHome,
          registry: mechanism.registry,
          settings: mechanism.stored,
          live,
          warn: (slug, error, message) => logger.warn({ err: error, receptionist: slug }, message),
        });
  // The try-it conversations (PANT-3007): the stored receptionists with no memory, and no live side.
  const tryIt =
    mechanism.stored === undefined
      ? undefined
      : createStoredTry({
          runtime: openedHome,
          registry: mechanism.registry,
          settings: mechanism.stored,
          warn: (slug, error, message) => logger.warn({ err: error, receptionist: slug }, message),
        });
  // The connected text channels of every ready receptionist, side by side with its phone channel
  // (channels plan 4.2). They need the stored settings, like the Talk page.
  const warnFor = (slug: string, error: unknown, message: string) =>
    logger.warn({ err: error, receptionist: slug }, message);
  const connected: ConnectedSide | undefined =
    mechanism.stored === undefined
      ? undefined
      : createConnectedSide({
          home,
          registry: mechanism.registry,
          runtime: openedHome,
          settings: mechanism.stored,
          live,
          async read(slug) {
            // Asked every few seconds while calls are live, so it must never take a write lock.
            const { document } = await readReceptionistFile(home, slug, readSettings);
            return {
              channels: document.channels ?? [],
              text: textLimitsOf(document),
              expireDays: repliesExpireDaysOf(document),
              ...(document.replies?.hold === undefined ? {} : { repliesHoldDefault: document.replies.hold }),
              humanReviewReply: document.human_review?.reply === true,
              responding: respondingOf(document),
            };
          },
          ...(opts.channelsPollMs === undefined ? {} : { pollMs: opts.channelsPollMs }),
          peers: (slug) => createAgentPeers(home, slug),
          publicAddress: () => readInstallSetting(home, PUBLIC_BASE_URL_KEY),
          // The operator's private replies to the internal assistant, read before the Slack conversation
          // (s18-operator-replies). Late-bound: the meetings are made below, and a message comes after start.
          operatorReply: (slug, message) =>
            slackOperatorReplies({
              secrets: secretsBackend,
              async reply(to, text) {
                const by = { actor: 'operator', via: 'api', client: 'slack' } as const;
                const result = await meetings.companionReply(to as Slug, { text }, by);
                return result.ok ? result.message : result.reason;
              },
              // A short fixed confirmation in the verified DM (s18-speak-up), never the reply's words.
              confirm: (to, text) => noteDelivery?.tell(to, text) ?? Promise.resolve(false),
              ignored: (to, reason) => meetings.companionIgnored(to as Slug, reason),
            })(slug, message),
          // Late-bound, as above: the replies are made below.
          async holdReply(slug, channelId, draft) {
            const { document } = await readReceptionistFile(home, slug, readSettings);
            const held = await runningReplies.hold(home, slug, {
              sessionId: draft.sessionId,
              channelId,
              thread: draft.thread,
              inReplyTo: draft.inReplyTo,
              contactId: draft.contactId,
              draftText: draft.text,
              expireDays: repliesExpireDaysOf(document),
              stopReason: draft.stopped,
              keepWords: draft.keep,
              partsLeft: draft.partsLeft,
            });
            if (!held.ok) throw new Error(held.reason);
          },
          tell: async (slug, text) => {
            await notices?.tell(slug, text);
          },
          warn: warnFor,
        });
  // Dates in outgoing messages are checked against the calendars connected here (s46-dates).
  const closeDiary =
    mechanism.stored === undefined
      ? undefined
      : serveDiary(
          home,
          installDiary({
            home,
            runtime: openedHome,
            slugs: async () =>
              (await coreServices.listReceptionists(home)).filter((r) => r.state === 'ready').map((r) => r.slug),
            warn: warnFor,
          }),
        );
  // Notetaker fallback (PANT-2763): the offer of local capture goes to the operator's own channels, once.
  const fallback = createMeetingFallbackServices({ notify: async (slug, text) => notices?.tell(slug, text) });
  const meetings = createLiveMeetings({
    followUpSlugs: async () =>
      (await coreServices.listReceptionists(home)).filter((r) => r.state === 'ready').map((r) => r.slug),
    home,
    registry: mechanism.registry,
    runtime: openedHome,
    live,
    // The call screen's points step (s24-points) runs under the room's gate, wall and spend.
    screen: live.screenRoom,
    kinds: mechanism.joinerKinds,
    keepName: keepOperatorName,
    warn: warnFor,
    ...(opts.meetingsClock === undefined ? {} : { clock: opts.meetingsClock }),
    ...(opts.memory === undefined ? {} : { memory: opts.memory }),
    // Networking mode (PANT-2766): the intro ask and the follow-up packet go to the operator's channels.
    notify: async (slug, text) => notices?.tell(slug, text),
    // Cover for me's ask (s19-ask-first): a push of kind cover carries the meeting id only (D77, D92).
    push: async (slug, id) => pushing?.notifier.notify('cover', id, slug),
    coverLink: (_slug, id) =>
      operatorUrl === undefined ? undefined : `${operatorUrl.replace(/\/$/, '')}/ui/live/${encodeURIComponent(id)}`,
    // Private notes (s18-private-notes): the verified Slack DM and a `companion` push, nowhere else.
    privateNote: (slug, id, note, mode) => {
      void noteDelivery?.deliver(slug, id, note, mode).catch((error: unknown) => {
        warnFor(slug, error, 'a private note could not be delivered');
      });
    },
    // A room line waiting for the operator's yes (s18-speak-up): to the verified Slack DM with how to approve it.
    roomLine: (slug, id, { lineId, text }) => {
      const approve = `cardea meetings companion approve ${slug} ${id} ${lineId}`;
      const body = `It would like to say in the room, if you say yes within a minute:\n> ${text}\nTo say yes, run: ${approve}`;
      void noteDelivery?.tell(slug, body).catch((error: unknown) => {
        warnFor(slug, error, 'a room line could not be sent for approval');
      });
    },
    readiness: readinessWith(mechanism),
    async harvest(slug, id) {
      const { added, incomplete } = await meetingContacts(mechanism).extract(home, slug, id, {
        actor: 'system',
        via: 'cli',
      });
      // The follow-up packet (PANT-2767) rides on the same push; a packet that fails leaves the harvest line.
      const by = { actor: 'system', via: 'cli' } as const;
      const packet = await meetingContacts(mechanism)
        .followUp(home, slug, id, by)
        .catch((error: unknown) => warnFor(slug, error, 'the follow-up packet could not be built'));
      await notices?.tell(slug, harvestLine(slug, id, added, incomplete, packet ?? undefined));
    },
    fallback: async (slug, id) => {
      await fallback.observe(home, slug, id);
    },
  });
  // Local capture (PANT-2762): the running service holds the audio of every capture.
  const capture = createMeetingCaptureServices({
    live: {
      source(wanted) {
        const id = pickCaptureSource(wanted);
        return id === undefined ? undefined : createProcessCaptureSource(id);
      },
      // The voice pair's own speech first; without one, the Google key the receptionist already has (PANT-3740).
      speech: async (slug) => (await mechanism.captureSpeech(openedHome(), slug)) ?? talkGoogle?.listening(slug),
      // Opt-in (s18-notice): what a capture hears feeds the inside step for that meeting.
      inside: async (slug, meetingId) => meetings.insideFeed?.(slug, meetingId),
      // The call screen's steps may run on a capture with its notice (s24-listening-gate).
      listening: (slug, meetingId, running, reason) => live.screenGate.capture(slug, meetingId, running, reason),
      notify: async (slug, text) => notices?.tell(slug, text),
    },
  });
  const runningReplies = createRepliesService({
    deliver: async (slug, reply, text, how) => {
      const instance = connected?.get(slug)?.instance(reply.channelId);
      if (instance?.sendReply === undefined) {
        throw new Error(`Channel ${reply.channelId} is not running for ${slug}.`);
      }
      await instance.sendReply(approvedReply(reply, text, how));
    },
    mailConnections: storedMailConnections,
    sendHeld: async (slug, reply, how) => {
      const instance = connected?.get(slug)?.instance(reply.channelId);
      if (instance?.sendHeld === undefined) {
        throw new Error(`Channel ${reply.channelId} is not running for ${slug}.`);
      }
      return instance.sendHeld(reply.id, how);
    },
    writeHeld: async (slug, reply, how) => {
      const instance = connected?.get(slug)?.instance(reply.channelId);
      if (instance?.writeHeld === undefined)
        throw new Error(`Channel ${reply.channelId} is not running, so nothing was written.`);
      await instance.writeHeld(reply.id, how);
    },
    resume: (slug, channelId, sessionId) => {
      connected?.get(slug)?.instance(channelId)?.resumeHeldReply?.(sessionId);
    },
    notify: async (slug, text) => notices?.tell(slug, text),
  });
  const baseServices = instanceServices(env, mechanism, logger);
  const liveLinkedin = linkedinService(mechanism, linkedinPolicy, live);
  const services: OperationServices = {
    ...baseServices,
    linkedin: liveLinkedin,
    desk: deskService(mechanism, liveLinkedin),
    ...live.services,
    // The call screen's lookups (s24-research) through the receptionist's chosen adapter, on the shared home.
    lookup: (_home, slug) => lookupOf(openedHome().resolver, slug, lookupCompany),
    meetingChat: createMeetingChatServices({ bus }),
    meetingCapture: capture,
    meetingFallback: fallback,
    operatorCalls,
    ...(talk === undefined ? {} : { talk }),
    ...(tryIt === undefined ? {} : { tryIt }),
    meetings: createMeetingsServices({
      registry: mechanism.registry,
      settings: createSettingsServices({ registry: mechanism.registry }),
      kinds: mechanism.joinerKinds,
      open: (h) => mechanism.open(h),
      readiness: readinessWith(mechanism),
      live: meetings,
      ...(opts.meetingsClock === undefined ? {} : { now: opts.meetingsClock.now }),
    }),
    yourCalendars: createYourCalendars({
      registry: mechanism.registry,
      open: (h) => mechanism.open(h),
      kinds: mechanism.joinerKinds,
      settings: createSettingsServices({ registry: mechanism.registry }),
      ...(opts.meetingsClock === undefined ? {} : { now: opts.meetingsClock.now }),
    }),
    // The daily morning brief (PANT-3340) sends through the connections this service holds.
    ...(connected === undefined
      ? {}
      : { dailyBrief: { channelsOf: (slug: string) => connected.get(slug), operatorUrl: () => operatorUrl } }),
    ...(connected === undefined
      ? {}
      : {
          // The running service holds the mail connections, so it prepares a dispatch's mail drafts (PANT-2939).
          dispatch: {
            contactCheck: contactCheckIn(openedHome),
            async dial(slug, from, to, permit) {
              const row = await bindingStore?.getReceptionist(slug);
              const base = await readInstallSetting(home, PUBLIC_BASE_URL_KEY);
              if (!bindingStore || row?.state !== 'ready' || !base?.startsWith('https://'))
                throw new Error('Phone service unavailable');
              const runtime = openedHome();
              const numbers = await runtime.resolver.get(slug, 'numbers');
              const channel = await runtime.resolver.get(slug, 'channel');
              if (!numbers.ok || numbers.adapterId !== 'numbers.plivo' || !channel.ok || channel.adapterId !== PLIVO)
                throw new Error('Plivo unavailable');
              const { routeId } = await createRouteBindings(bindingStore).bindRoute({ receptionistId: row.id }, PLIVO);
              await handOver(permit, { thread: '', text: CALL_TEXT, recipients: [to] });
              return (numbers.instance as PlivoNumbers).dial(
                from.slice(1),
                to.slice(1),
                base.replace(/\/+$/, '') + publicRoutePath('http', routeId, 'outbound'),
              );
            },
            mail: {
              has: (slug, connection) => connected.get(slug)?.instance(connection)?.compose !== undefined,
              async compose(slug, connection, message) {
                const instance = connected.get(slug)?.instance(connection);
                if (instance?.compose === undefined)
                  throw new Error(`Channel ${connection} is not running for ${slug}.`);
                const made = await instance.compose(message);
                return { thread: made.thread, replyId: made.held };
              },
            },
          },
          replies: runningReplies,
          // Searching old mail (PANT-5010) goes through the finder of a connection this service runs, at its pace.
          mailFinders: (h, slug) =>
            h !== home
              ? []
              : (connected.get(slug)?.running() ?? []).flatMap(({ id, instance }) =>
                  instance.findMail === undefined ? [] : [{ connection: id, finder: instance.findMail }],
                ),
          channels: createChannelsServices({
            registry: mechanism.registry,
            settings: createSettingsServices({ registry: mechanism.registry }),
            open: (h) => mechanism.open(h),
            running: (h, slug) => (h === home ? connected.get(slug) : undefined),
          }),
          async receptionistStatus(h) {
            const rows = await baseServices.receptionistStatus(h);
            if (h !== home) return rows;
            const views = new Map(channelRows(connected).map((view) => [view.slug, view.channels]));
            return rows.map((row) => {
              const channels = views.get(row.slug);
              return channels === undefined || channels.length === 0 ? row : { ...row, channels };
            });
          },
          async doctor(h, probeModel) {
            const findings = await baseServices.doctor(h, probeModel);
            if (h === home) {
              const rows = channelRows(connected);
              findings.push(...channelFindings(rows), ...(await bookingNoticeFindings(h, rows)));
            }
            return findings;
          },
        }),
    // A removal runs in the CLI's process; the calls it must not delete under are here.
    liveRemoval: createLiveRemoval({
      home,
      live,
      ...(talk === undefined ? {} : { talk }),
      runtime: () => runtime,
      log: logger,
    }),
  };
  const records = createCallRecordsService();
  // One notice per taken message, or per conversation that needs the operator, to every running
  // operator-only channel (channels plan 4.3). The caller's text only with `notices.include_summary`.
  let operatorUrl: string | undefined;
  notices =
    connected === undefined
      ? undefined
      : createNoticeDispatcher({
          bus,
          channelsOf: (slug) => connected.get(slug),
          daily: {
            slugs: () => connected.views().map((v) => v.slug),
            async claim(slug) {
              const file = await openReceptionistFile(home, slug as Slug);
              try {
                const report = await claimReport(file.store, yesterday());
                return report && reportText(report, operatorUrl);
              } finally {
                await file.close();
              }
            },
          },
          async includeSummary(slug) {
            const { document } = await readReceptionistFile(home, slug as Slug, readSettings);
            return document.notices?.include_summary === true;
          },
          async summary(slug, messageId) {
            const parsed = parseSlug(slug);
            if (!parsed.ok) return undefined;
            const { slug: file } = parsed;
            return (await onceStored(async () => (await records.callRecords(home, file)).getMessage(messageId)))
              ?.summary;
          },
          async callSummary(slug, callId) {
            const parsed = parseSlug(slug);
            if (!parsed.ok) return undefined;
            const { slug: file } = parsed;
            return (
              (await onceStored(async () => (await records.callRecords(home, file)).getCall(callId)))?.call.summary ??
              undefined
            );
          },
          operatorUrl: () => operatorUrl,
          warn: (fields, message) => logger.warn(fields, message),
        });
  // One morning brief a day for the whole install (PANT-3340): off until the operator sets a destination.
  const dailyBrief =
    connected === undefined
      ? undefined
      : startDailyBrief({
          home,
          now: () => Date.now(),
          channelsOf: (slug) => connected.get(slug),
          operatorUrl: () => operatorUrl,
          warn: (fields, message) => logger.warn(fields, message),
        });
  // The full notes of a meeting (PANT-4251): off until the operator chooses where they go.
  const notesTo =
    connected === undefined
      ? undefined
      : startNotesTo({
          home,
          now: () => Date.now(),
          channelsOf: (slug) => connected.get(slug),
          operatorUrl: () => operatorUrl,
          warn: (fields, message) => logger.warn(fields, message),
        });
  // Web push to the operator's subscribed browsers (s12-push): pending approvals, handovers, bookings
  // and taken messages, each as `{kind, id}` only.
  const secretsBackend = openSecretBackend({ home, env });
  const push = startPushService({
    home,
    bus,
    vapid: () => readVapidKeys(secretsBackend),
    publicBaseUrl: () => readInstallSetting(home, PUBLIC_BASE_URL_KEY),
    ...(opts.pushFetch === undefined ? {} : { fetch: opts.pushFetch }),
    warn: (fields, message) => logger.warn(fields, message),
  });
  pushing = push;
  noteDelivery = createNoteDelivery({
    bus,
    secrets: secretsBackend,
    slack: (slug) => noteSlackApi(secretsBackend, slug),
    link: (_slug, id) =>
      operatorUrl === undefined ? undefined : `${operatorUrl.replace(/\/$/, '')}/ui/live/${encodeURIComponent(id)}`,
    push: async (slug, id) => pushing?.notifier.notify('companion', id, slug),
    warn: (fields, message) => logger.warn(fields, message),
  });
  const streams = createEventStream({
    bus,
    journal,
    store: {
      async listEvents(scopeId, sessionId, afterSeq, limit) {
        const slug = parseSlug(scopeId);
        if (!slug.ok) return undefined;
        return (await records.callRecords(home, slug.slug)).listEvents(sessionId, afterSeq, limit);
      },
    },
  });

  let bindingStore: SystemStore | undefined;
  const closePublicSide = async (): Promise<void> => {
    // The channels end their calls first, so a talk with the operator is over when its side closes.
    await runtime?.close();
    await operatorCalls.close();
    await bindingStore?.close();
  };

  let listeners: Listeners;
  let stopHooks: () => Promise<void>;
  let closing: Promise<void> | undefined;
  let installWatch: InstallWatch | undefined;
  try {
    // One channel that cannot start is reported with its reason; the phone and the rest still run.
    const ready = receptionists.filter((r) => r.state === 'ready').map((r) => r.slug as Slug);
    // What an earlier run left half sent, before anything new can go out (s46-gate).
    const installed = await openSystemStore(home);
    try {
      await recoverSends(home, installed.outgoing, ready, Date.now, (slug, error) =>
        logger.warn({ receptionist: slug, err: error }, 'what an earlier run was sending could not be sorted out'),
      );
    } finally {
      await installed.close();
    }
    await connected?.start(ready);
    await meetings.start(ready);
    await capture.recover(home, ready, (slug, error) =>
      logger.warn({ receptionist: slug, err: error }, 'what an earlier run captured could not be stored'),
    );
    let mount: ((app: FastifyInstance) => void) | undefined;
    if (config.public !== undefined) {
      const open = openedHome();
      bindingStore = await openSystemStore(home);
      const bindings = createRouteBindings(bindingStore);
      await importLines(home);
      await clearBound(home);
      const registryStore = bindingStore;
      mount = createMount({
        adapters: routed,
        async resolveBinding(routeId) {
          // An install that moved somewhere else answers nothing here (PANT-2886).
          const standing = await registryStore.installSettings();
          if (movedAway(standing) !== undefined) return undefined;
          const line = await registryStore.phoneRoute(routeId);
          if (!line) return bindings.resolveBinding(routeId);
          if (!line.target) return undefined;
          const account = await registryStore.getReceptionist(line.account);
          if (account === undefined || heldNumbers(standing).has(account.id)) return undefined;
          const own = (await open.choose(line.account, 'channel'))?.settings as { numberE164?: string } | undefined;
          // An account's own first number is answered by its channel as it stands, with its meetings and dial-ins.
          if (line.target === line.account && own?.numberE164 === line.number) {
            return { scopeId: line.account, adapterId: line.channel };
          }
          const scopeId = `phone:${routeId}:${line.target}`;
          routesByRuntime.get(open)?.set(scopeId, { ...line, target: line.target, route: routeId });
          return { scopeId, adapterId: line.channel };
        },
        async routeFor(routeId, pathSuffix, body) {
          const number = pathSuffix === 'voice' ? calledNumber(body) : undefined;
          return number === undefined ? undefined : routeOfCalled(home, routeId, number);
        },
        // Asked on every request and never kept, so a settings revision serves the next request. A
        // connected text channel answers its own routes while it runs; once it stops or is
        // disconnected its binding names an adapter the resolver does not return, and is refused.
        resolve: channelAwareResolve(
          (scopeId, capability) => open.resolver.get(scopeId, capability),
          (scopeId) => connected?.get(scopeId),
          (scopeId, adapterId) => meetings.joiner(scopeId, adapterId),
        ),
        onFault: ({ stage, adapterId, error }) => logger.warn({ err: error, stage, adapterId }, 'public route failed'),
      });
    }
    // The account's list of the Cardeas on this computer, kept in no install (s29-org-menu, D140).
    const installs = openInstallsList(env, home);
    try {
      // The stored operator address and a check in progress pass the host guard (D92).
      const operatorHosts = createOperatorHosts(home, { readStored: systemStoreSettings.read });
      await operatorHosts.refresh();
      const extraHosts = (request: FastifyRequest) => operatorHosts.hosts(request);
      const controlPlugin = Object.assign(
        async (app: FastifyInstance) => {
          registerGuards(app, { bindHost: config.operator.host, env, extraHosts });
          await app.register(createApiPlugin(operations, { home, services }));
          if (env.CARDEA_MCP_HTTP === '1') {
            await app.register(
              createMcpHttpPlugin(
                operations,
                { home, services },
                {
                  policy: { bindHost: config.operator.host, allowedHosts: allowedHostsFrom(env), extraHosts },
                },
              ),
            );
          }
        },
        { [Symbol.for('skip-override')]: true },
      );
      listeners = await startListeners({
        config,
        readToken: createTokenReader(secretsPath(home)),
        resolveBearer: createTokenResolver(home),
        listReceptionists: () => receptionistStatus(home),
        audit: ({ kind }) => recordAudit(home, kind),
        log: logger,
        // The operator API, guards (skip-override) and optional MCP Streamable HTTP, on the operator listener only.
        control: controlPlugin,
        ui: createOperatorUi({
          bus,
          person: {
            ops: operations,
            services,
            saveModel: saveInstallModel,
            saveKeys: saveAdapterKeys,
            ...(opts.keyCheckFetch === undefined ? {} : { fetch: opts.keyCheckFetch }),
          },
          openSignIn: async (slug) => openSignInView(scopeFor(home, slug, 'channel.meet-browser')),
          home,
          env,
          bindHost: config.operator.host,
          extraHosts,
          audit: (kind) => recordUiAudit(home, kind),
          // The Talk page's voice (PANT-3415): a leg into the receptionist's running local voice pair, else
          // one on its Google key (PANT-3420).
          // A setup interview is held on the Google key (PANT-3461).
          voice: async (name, how) => {
            const slug = name as Slug;
            if (how.interview !== undefined) return talkGoogle?.leg(slug, how);
            const { trying } = how;
            const voice = trying === undefined ? undefined : triedVoice(home, trying);
            const route = await voiceRoute(slug, voice);
            if (route === 'pair')
              return opts.talkVoice?.leg(slug, trying) ?? phoneRooms(openedHome(), slug).server?.talk?.(trying);
            return route === 'google' ? talkGoogle?.leg(slug, how) : undefined;
          },
          // Speaking into a text box (PANT-3517): the speech-to-text Talk by voice would use, in the same order, so the
          // page's "who hears it" line from talk.voice holds for it too.
          dictation: async (slug) =>
            (await voiceRoute(slug as Slug)) === 'pair'
              ? ((await opts.talkVoice?.listening?.(slug)) ??
                mechanism.voiceSpeech(home, openedHome(), slug as Slug).catch(() => undefined))
              : talkGoogle?.listening(slug as Slug).catch(() => undefined),
          // The other Cardeas of this computer and "Add an organisation" (s29-org-menu, D140).
          installs: {
            list: installs,
            add: (name, ownPort) =>
              addOrganisation(name, {
                home,
                ownPort,
                list: installs,
                ...(services.where === undefined ? {} : { where: services.where }),
                prepare: prepareInstance,
                answers: ownRunningService,
              }),
          },
          ...(opts.uiDist === undefined ? {} : { dist: opts.uiDist }),
        }),
        events: streams,
        addressCheck: addressCheckMount(home),
        certificateGate: certificateGate(home, publicAddressStore.read),
        liveMedia: liveMediaMount({ media }),
        characterModels: characterModelMount({ home, answering: (slug) => pairedPresence(home, slug) }),
        ...(services.recordingPlayback === undefined
          ? {}
          : { recordings: recordingPlaybackMount({ home, play: services.recordingPlayback }) }),
        ...(mount === undefined ? {} : { mount }),
      });
    } catch (error) {
      throw bindError(error);
    }
    // This install's entry in the account's list of Cardeas (s29-org-menu), so the menu of another one links here.
    // Best effort, and only where 127.0.0.1 reaches the operator listener.
    if (LISTED_HOSTS.has(config.operator.host)) {
      try {
        const name = (await services.listReceptionists(home))
          .map((one) => installName(one.brand))
          .find((one) => one !== undefined);
        const { port } = listeners.operator.server.address() as AddressInfo;
        if (name !== undefined) installs.remember({ name, address: localAddress(port) });
      } catch (error) {
        logger.warn({ err: error }, 'the list of Cardeas on this computer could not be written');
      }
    }
    /** The calls live now, of every receptionist of the home, also one the browser made after the start. */
    const callsNow = async (): Promise<number> => {
      const registry = await openSystemStore(home);
      let slugs: string[];
      try {
        slugs = (await registry.listReceptionists()).map((row) => row.slug);
      } finally {
        await registry.close();
      }
      let calls = 0;
      for (const slug of slugs) calls += (await live.services.liveCalls(home, slug as Slug)).list().length;
      return calls;
    };
    try {
      const hooks = [...(opts.hooks ?? startHooks)];
      const settings = mechanism.stored;
      // Without a terminal sink the one-time link cannot be delivered. Embedded
      // services with their own hooks must never start or download voice children.
      if (settings && opts.voice?.announce) {
        hooks.push(
          storedVoiceHook(
            receptionists.filter((r) => r.state === 'ready').map((r) => r.slug as Slug),
            (slug) =>
              openStoredVoice({
                home,
                slug,
                runtime: openedHome(),
                registry: mechanism.registry,
                settings,
                live,
                warn: (error, message) => warnFor(slug, error, message),
              }),
            voiceReady,
            { ...voicePorts, ...opts.voice },
          ),
        );
      }
      stopHooks = await runStartHooks(
        hooks,
        {
          home,
          env,
          log: logger,
          operatorUrl: urlOf(listeners.operator),
          ...(listeners.public === undefined ? {} : { publicUrl: urlOf(listeners.public) }),
          ...(bindingStore === undefined ? {} : { bindings: createRouteBindings(bindingStore) }),
          ...(runtime === undefined ? {} : { runtime }),
          ...(bindingStore === undefined ? {} : { install: installSettingsOf(bindingStore) }),
          liveCalls: callsNow,
          missed: (slug, callId) => live.missed?.(slug, callId),
        },
        (name, error) => logger.warn({ err: error, hook: name }, 'start hook failed to stop'),
      );
    } catch (error) {
      await Promise.allSettled([listeners.operator.close(), listeners.public?.close()]);
      throw error;
    }
    // A program the installer puts in place is picked up once nothing is live (PANT-3605).
    const restartForUpdate = opts.restartForUpdate;
    installWatch =
      restartForUpdate === undefined
        ? undefined
        : watchNewInstall({
            home,
            running: version,
            live: async () => ({
              calls: await callsNow(),
              meetings: (await meetingFacts(home, Date.now())).meetingsInProgress,
            }),
            restart: restartForUpdate,
            warn: (message, error) => logger.warn({ err: error }, message),
          });
    // Where a CLI command on this home finds this service (the removal of a receptionist on a call).
    try {
      writeRunFile(home, {
        pid: process.pid,
        operatorUrl: urlOf(listeners.operator),
        ...(listeners.public === undefined ? {} : { publicUrl: urlOf(listeners.public) }),
        ...(installWatch === undefined ? {} : { restartsOnInstall: true }),
      });
    } catch (error) {
      logger.warn({ err: error }, 'the run file could not be written; a removal will not wait for live calls');
    }
  } catch (error) {
    streams.dispose();
    await talkGoogle?.close().catch(() => undefined);
    await talk?.dispose().catch(() => undefined);
    await tryIt?.dispose().catch(() => undefined);
    notices?.close();
    dailyBrief?.close();
    notesTo?.close();
    push.close();
    await meetings.close().catch(() => undefined);
    await connected?.close().catch(() => undefined);
    closeDiary?.();
    live.close();
    journal.close();
    await closePublicSide().catch(() => undefined);
    throw error;
  }

  operatorUrl = urlOf(listeners.operator);
  // Last, with or without a public listener: a meeting that is due is joined at once, and dialling in
  // needs the address the carrier calls back.
  await meetings.watch(receptionists.filter((r) => r.state === 'ready').map((r) => r.slug as Slug));
  // What is older than a receptionist's retention period is deleted now and once a day.
  const retention: RetentionSchedule = startRetention({
    receptionists: () => receptionistStatus(home),
    expires: (slug) => hasSomethingToExpire(home, slug),
    async open(slug) {
      // By the replies themselves, which tell the operator; the sweep would drop them without a word.
      await runningReplies.expire(home, slug);
      return openDataHandling(mechanism, home, slug);
    },
    log: logger,
  });
  // What was said becomes findable a moment after a conversation ends, and once for all earlier ones (PANT-4255).
  const findIndex = startFindIndex({
    home,
    receptionists: () => receptionistStatus(home),
    live: async (slug) => (await live.services.liveCalls(home, slug)).list().length > 0,
    log: logger,
  });
  // Recordings still at the phone company are brought here now and every ten minutes (PANT-3736).
  const recordings = startRecordingsCollection({
    round: async () =>
      collectRecordings({
        home,
        slugs: (await receptionistStatus(home)).filter((r) => r.state === 'ready').map((r) => r.slug),
        open: (opened) => mechanism.open(opened),
        registry: mechanism.registry,
        log: logger,
      }),
    log: logger,
  });
  // Every night at 03:00, a copy of every receptionist to the install storage adapter, when one other
  // than this machine is chosen (PANT-2887: storage.restic sends it off-site, encrypted).
  // The choice is read each night, so connecting backups while this runs needs no restart.
  const nightly = startNightlyStorageCopy({
    home,
    open: async () => (await openInstallStorage(home, { env })).storage,
    adapterRegistry: mechanism.registry,
    due: async () => (await installStorageAdapterId(home)) !== DEFAULT_STORAGE_ADAPTER,
    onDone: (result) =>
      logger.info(
        { stamp: result.stamp, snapshot: result.snapshot, receptionists: result.receptionists.length },
        'nightly backup sent to the install storage adapter',
      ),
    onError: (error) => logger.warn({ err: error }, 'nightly backup to the install storage adapter failed'),
  });
  // A published phone agent follows its receptionist's public facts (s28-phone-agent): republished when they change.
  const phoneAgentServices = createPhoneAgentServices({ open: (opened) => mechanism.open(opened) });
  const phoneAgentRefresh = startPhoneAgentRefresh({
    receptionists: () => receptionists.filter((r) => r.state === 'ready').map((r) => r.slug),
    refresh: (slug) => phoneAgentServices.refresh(home, slug as Slug),
    warn: (message) => logger.warn(message),
  });
  // Holds the drafts and follow-ups of dispatches that wait, and delivers outcomes to a webhook (PANT-2939).
  const dispatches = startDispatchTicker({
    receptionists: () => receptionists.filter((r) => r.state === 'ready').map((r) => r.slug),
    work: (slug) =>
      withDispatch(home, slug as Slug, { ...(services.dispatch ?? {}) }, dispatchSettings, async (engine, store) => {
        await engine.work();
        // A one-pager ask a call made leaves by itself only with `house_rules.one_pager_auto_send` on (PANT-3530).
        if (connected !== undefined)
          await autoSendCallOnePagers(store, (id) =>
            runningReplies.approve(home, slug as Slug, id, undefined, { automatic: true }),
          ).catch((error: unknown) => logger.warn({ err: error }, 'a one-pager email was not sent by itself'));
      }),
    log: logger,
  });
  // Messages in the owner's name that wait for an approval in Human Review (PANT-3807): filed, followed and
  // sent once approved. Idle while no `human_review` kind is on.
  const humanReviews = startDispatchTicker({
    receptionists: () => receptionists.filter((r) => r.state === 'ready').map((r) => r.slug),
    work: (slug) =>
      workHumanReview({
        home,
        slug: slug as Slug,
        open: () => mechanism.open(home),
        instance: (channelId) => connected?.get(slug)?.instance(channelId),
        mailConnections: storedMailConnections,
        notify: async (text) => notices?.tell(slug, text),
        now: () => new Date(),
      }),
    log: logger,
    everyMs: 15_000,
  });
  // What the last run did not finish: calls that cannot be searched yet, and card updates.
  const comparisons = startComparisons(
    mechanism,
    home,
    receptionists.filter((r) => r.state === 'ready').map((r) => r.slug as Slug),
    {
      // The notes of a call reach the operator by themselves (PANT-3400): a push and a notice on their channels.
      notesWritten(slug, callId, notes) {
        void push.notifier.notify('notes', callId, slug);
        const link =
          operatorUrl === undefined
            ? undefined
            : `${operatorUrl.replace(/\/$/, '')}/ui/calls/${encodeURIComponent(callId)}`;
        void notices?.tell(slug, notesNotice(notes, link));
      },
    },
  );
  // The notetaker adapter's signal (PANT-2763): asked only where the notes source says whether its bot is in.
  const briefs = startBriefs(
    home,
    receptionists.filter((r) => r.state === 'ready').map((r) => r.slug as Slug),
    operatorUrl,
    (slug) =>
      connected
        ?.get(slug)
        ?.running('operator_only')
        .some((c) => typeof c.instance.notify === 'function')
        ? notices
        : undefined,
    (slug) => logger.warn({ receptionist: slug }, 'booking research unavailable'),
  );
  // The value rating of new bookings and mail threads (s21-value-rating, PANT-3402): operator only.
  const value = startValue({
    home,
    slugs: receptionists.filter((r) => r.state === 'ready').map((r) => r.slug as Slug),
    bus,
    async model(slug) {
      const runtime = mechanism.open(home);
      const resolved = await runtime.resolver.get(slug, 'llm').catch(() => undefined);
      // The receptionist's CRM (s21-crm-gigradar); none chosen, or one that cannot open, means none.
      const crm = await runtime.resolver.get(slug, 'crm').catch(() => undefined);
      return {
        llm: resolved?.ok === true ? (resolved.instance as LlmAdapter) : undefined,
        crm: crm?.ok === true ? (crm.instance as Crm) : undefined,
        close: () => runtime.close(),
      };
    },
    warn: (slug) => logger.warn({ receptionist: slug }, 'value rating unavailable'),
    // A suggestion that waits for the operator (s21-suggest-confirm): kind `approval` and its id only (D92).
    ask: (slug, id) => void pushing?.notifier.notify('approval', id, slug),
    // An operator call assigned at once under `assign_and_tell` (s21-autonomy-ladder): kind `booking`, id only.
    tell: (slug, id) => void pushing?.notifier.notify('booking', id, slug),
  });
  const notetakers = startNotetakerWatch({
    home,
    slugs: receptionists.filter((r) => r.state === 'ready').map((r) => r.slug as Slug),
    fallback,
    async source(slug) {
      const runtime = mechanism.open(home);
      const resolved = await runtime.resolver.get(slug, 'notes_source').catch(() => undefined);
      if (resolved?.ok !== true) {
        await runtime.close();
        return undefined;
      }
      return { source: resolved.instance as NotesSource, close: () => runtime.close() };
    },
  });
  // The transcript a meeting service made itself (PANT-4312), for meetings Cardea lacks words of.
  const transcripts = startTranscriptWatch({
    mechanism,
    home,
    slugs: receptionists.filter((r) => r.state === 'ready').map((r) => r.slug as Slug),
  });
  const cardRetries = startCardRetries({
    receptionists: receptionists.filter((r) => r.state === 'ready').map((r) => r.slug as Slug),
    waiting: (slug) => hasWaitingMemory(home, slug),
    open: (slug, signal) =>
      openCallerCards(mechanism, home, slug, {
        signal,
        warn: (error, message) => logger.warn({ err: error, receptionist: slug }, message),
      }),
    log: logger,
  });

  return {
    operatorUrl,
    ...(listeners.public === undefined ? {} : { publicUrl: urlOf(listeners.public) }),
    receptionists,
    // Without the public listener nothing can reach a routed adapter.
    answering: listeners.public === undefined ? [] : answering,
    warnings,
    listeners,
    events: { bus, journal },
    screen: live.screenRoom,
    channels: () => connected?.views() ?? [],
    // Streams end first so no client holds a listener open, then hooks, newest first, then the listeners, then what the public side held open. A second call waits for the first.
    close() {
      closing ??= (async () => {
        installWatch?.stop();
        removeRunFile(home, process.pid);
        capture.closeAll();
        streams.dispose();
        live.close();
        nightly.stop();
        await Promise.all([
          phoneAgentRefresh.stop(),
          retention.stop(),
          findIndex.stop(),
          recordings.stop(),
          cardRetries.stop(),
          comparisons.stop(),
          notetakers.stop(),
          transcripts.stop(),
          briefs.stop(),
          value.stop(),
          dispatches.stop(),
          humanReviews.stop(),
        ]);
        await stopHooks();
        await Promise.all([listeners.operator.close(), listeners.public?.close()]);
        // Open test conversations are hung up and written like any other call.
        await talkGoogle?.close();
        await talk?.dispose();
        // Try-it conversations keep nothing; they are only hung up.
        await tryIt?.dispose();
        // Every meeting is left, and its conversation recorded, while the phone channel is still there.
        await meetings.close();
        // Each connected channel's signal is aborted once; its open sessions finish and are recorded,
        // and the notices of their outcomes are sent before the channels go.
        await notices?.settled();
        notices?.close();
        dailyBrief?.close();
        notesTo?.close();
        await push.notifier.settled();
        push.close();
        await connected?.close();
        closeDiary?.();
        await closePublicSide();
        journal.close();
        await Promise.all([records.close(home), closeCoreStores(home)]);
      })();
      return closing;
    },
  };
}

/** The ready receptionists whose settings name an adapter that declares routes: as a channel, a connected text channel or a meeting joiner. */
async function usingRoutedAdapter(
  mechanism: AdapterMechanism,
  home: HomePath,
  receptionists: readonly ReceptionistStatus[],
  routed: readonly RoutedAdapter[],
): Promise<string[]> {
  const open = mechanism.open(home);
  const slugs: string[] = [];
  try {
    for (const receptionist of receptionists) {
      if (receptionist.state !== 'ready') continue;
      // A connected text channel or a joiner whose adapter declares routes is answered on the public listener too.
      try {
        const stored = await receptionistSettings(home, receptionist.slug as Slug);
        const entries = stored.ok
          ? [...(stored.settings.document.channels ?? []), ...meetingsOf(stored.settings.document).joiners]
          : [];
        if (entries.some((entry) => routed.some((adapter) => adapter.adapterId === entry.id))) {
          slugs.push(receptionist.slug);
          continue;
        }
      } catch {
        // As below: the settings check reports settings that cannot be read.
      }
      for (const adapter of routed) {
        try {
          const choice = await open.choose(receptionist.slug as Slug, adapter.capability);
          if (choice?.adapterId === adapter.adapterId && !slugs.includes(receptionist.slug)) {
            slugs.push(receptionist.slug);
          }
        } catch {
          // Settings that cannot be read are the settings check's to report.
        }
      }
    }
    return slugs;
  } finally {
    await open.close();
  }
}

/** The install settings as a start hook reads and writes them: keys and values, each write audited without its value. */
/** The install storage adapter id the install settings name. */
async function installStorageAdapterId(home: HomePath): Promise<string> {
  const registry = await openInstalledRegistry(home);
  try {
    return installStorageChoice(await registry.installSettings()).adapter;
  } finally {
    await registry.close();
  }
}

function installSettingsOf(store: SystemStore): NonNullable<StartHookContext['install']> {
  return {
    read: () => store.installSettings(),
    async set(key, value) {
      await store.setInstallSetting(key, value, {});
    },
  };
}

export interface AdapterMechanismOptions {
  /** Supplied by the service bootstrap. Without speech support Meet uses captions. */
  loadMeetingSpeech?: () => Promise<typeof import('./meeting-speech.js')>;
  /** The process environment; secrets and nothing else are read from it. */
  env?: Env;
  /** Where a failed audit write is reported. Without it the failure is dropped. */
  logger?: Logger;
  /** Test seams. Production uses the eleven capability ids, the static adapter list and this version's choice. */
  capabilities?: readonly string[];
  adapters?: readonly AdapterDescriptor<string>[];
  choose?: ChooseAdapter;
  /** Which adapters join meetings, and how; this build's list by default. */
  joinerKinds?: JoinerKinds;
  /**
   * Reads each receptionist's stored settings: its adapter choice then comes from its own settings
   * document, and its phone channel is wired to them. `cli/services.ts` supplies it. Without it the
   * default settings chooser still applies, but the phone channel is not wired.
   */
  stored?: StoredSettingsAccess;
  /** Test seam: how a phone agent adapter reaches its provider, in place of the network (PANT-3646). */
  phoneAgentFetch?: typeof fetch;
  /** Test seam: how the page asks the public address whether it answers, in place of the network (PANT-4118). */
  addressFetch?: Fetcher;
}

/** The adapter mechanism of one process: one registry, and one resolver per opened home. */
export interface AdapterMechanism {
  readonly registry: Registry;
  /** Which adapters of the registry join meetings. */
  readonly joinerKinds: JoinerKinds;
  /** How receptionists' stored settings are read; absent in a process built without them. */
  readonly stored?: StoredSettingsAccess;
  /** How the public address is asked; the network when absent. */
  readonly addressFetch?: Fetcher;
  /** The functions behind the `adapters` operations; merge them into the operation services. */
  readonly services: AdapterServices & { wizard: WizardServices };
  /**
   * Opens a home with its own resolver. The caller closes it. With `live`, the phone calls it takes
   * publish their events there; only the running service passes one.
   */
  open(home: HomePath, live?: LiveSide): HomeRuntime;
  /** The adapter findings and install-default notes of every receptionist, for `doctor`. */
  doctor(home: HomePath, probeModel?: boolean): Promise<AdapterFinding[]>;
  /** A receptionist's streaming speech adapter, for local capture; undefined when it has none. */
  captureSpeech(runtime: HomeRuntime, slug: Slug): Promise<StreamingStt | undefined>;
  /**
   * The speech-to-text of a receptionist's browser voice pair (OpenAI with its key, or a speech server of your own),
   * alone, for speaking into a text box (PANT-3517); undefined when it has none.
   */
  voiceSpeech(home: HomePath, runtime: HomeRuntime, slug: Slug): Promise<StreamingStt | undefined>;
}

/**
 * Builds the registry from the static adapter list and, per home, the resolver. This is the only
 * place either is built (B4.12). `secrets` always resolves to `secrets.local`, whatever `choose`
 * says (B4.16), and every selection the resolver reports becomes an `adapter_selected` audit row.
 */
export function createAdapterMechanism(opts: AdapterMechanismOptions = {}): AdapterMechanism {
  const env = opts.env ?? process.env;
  const stored = opts.stored;
  /** The home and the open runtime each scope was made for, so a wired adapter reads its own home. */
  const made = new WeakMap<object, { home: HomePath; runtime: HomeRuntime; live?: LiveSide; line?: RoutedLine }>();
  /** Per open home: which of a receptionist's phone channels has a call, across a settings change. */
  const callOwners = new WeakMap<HomeRuntime, Map<string, CallOwners>>();
  const ownersOf = (runtime: HomeRuntime, slug: string): CallOwners => {
    const bySlug = callOwners.get(runtime) ?? new Map<string, CallOwners>();
    callOwners.set(runtime, bySlug);
    const owners = bySlug.get(slug) ?? createCallOwners();
    bySlug.set(slug, owners);
    return owners;
  };
  /** The rate of the loop handed to the meeting page, which resamples it to its own. */
  const MEET_ROOM_SOUND_RATE = 16000;
  /**
   * The room sound of one call or meeting of a receptionist (D79): its stored choice, played by the
   * room sound adapter chosen for it, or by this build's own when none is. Undefined for none.
   */
  const roomSoundFor = async (
    home: HomePath,
    slug: string,
    sampleRate: number,
    runtime?: HomeRuntime,
  ): Promise<RoomSoundBed | undefined> => {
    try {
      const { document } = await readReceptionistFile(home, slug as Slug, readSettings);
      const settings = roomSoundOf(document);
      if (settings.choice === 'none') return undefined;
      const chosen = await runtime?.resolver.get(slug, ROOM_SOUND_CAPABILITY);
      const adapter = chosen?.ok ? (chosen.instance as RoomSoundAdapter) : roomSoundClips;
      const bed = adapter.open({ home, settings, sampleRate });
      if (bed?.missing !== undefined) {
        opts.logger?.warn(
          { receptionist: slug, sound: bed.missing, instead: bed.clip.name },
          'A background sound is gone or cannot be read; another one plays in its place.',
        );
      }
      return bed;
    } catch {
      return undefined;
    }
  };
  const wirePhone = async (scope: Scope) => {
    const origin = made.get(scope);
    if (origin === undefined || stored === undefined) {
      throw new Error(
        `${phoneTwilioUnwired.id}: phone calls are answered by the running service; start it with cardea start.`,
      );
    }
    return storedPhoneWiring({
      home: origin.home,
      slug: scope.id as Slug,
      runtime: origin.runtime,
      registry,
      settings: stored,
      owners: ownersOf(origin.runtime, scope.id),
      ...(origin.line ? { line: origin.line } : {}),
      ...(opts.logger ? { log: opts.logger } : {}),
      ...(origin.live === undefined ? {} : { live: origin.live }),
    });
  };
  const wiredPhone = phoneTwilioDescriptor(async (scope) => {
    const wiring = await wirePhone(scope);
    // Stored wiring refuses a raw-stream runtime off the Plivo path; this says so to the type checker too.
    if (takesMedia(wiring.runtime)) throw new Error(`${phoneTwilioUnwired.id}: this runtime answers Plivo lines only`);
    return { ...wiring, runtime: wiring.runtime };
  });
  /** Per open home: the calls of all its Plivo lines, for the limit of the phone account (PANT-4256). */
  const accountCalls = new WeakMap<HomeRuntime, AccountCalls>();
  const callsOf = (home: HomePath, runtime: HomeRuntime): AccountCalls => {
    const calls =
      accountCalls.get(runtime) ?? createAccountCalls({ limit: () => phoneCallsAtOnce(home), now: Date.now });
    accountCalls.set(runtime, calls);
    return calls;
  };
  const wiredPlivo = plivoDescriptor(async (scope) => {
    const origin = made.get(scope);
    if (!origin) throw new Error('Unknown Plivo scope');
    const wiring = await wirePhone(scope);
    // The account the line's number belongs to: people are rung from the same number (PANT-4151).
    const numbers = async () => {
      const found = await origin.runtime.resolver.get(origin.line?.account ?? scope.id, 'numbers');
      return found.ok && found.adapterId === 'numbers.plivo' ? (found.instance as PlivoNumbers) : undefined;
    };
    const calls = callsOf(origin.home, origin.runtime);
    const { document } = await readReceptionistFile(origin.home, scope.id as Slug, readSettings);
    // A meeting is called from the receptionist's own number, never from one it only answers.
    const dialsMeetings =
      origin.line === undefined
        ? plivoMeetingDial({
            home: origin.home,
            slug: scope.id as Slug,
            runtime: origin.runtime,
            document,
            numbers,
            async lineFree(lastCall) {
              const account = await numbers();
              return calls.lineFree(lastCall, account && (() => account.liveCalls()));
            },
          })
        : undefined;
    return {
      ...wiring,
      ...(dialsMeetings === undefined ? {} : { dialsMeetings }),
      countCalls: calls.count,
      noLine: () => origin.live?.noLine?.(scope.id as Slug),
      ...(origin.live?.operatorCall === undefined ? {} : { operatorCall: origin.live.operatorCall() }),
      outbound: (event) =>
        withDispatch(origin.home, scope.id as Slug, {}, dispatchSettings, (engine, store) =>
          onCall(engine, store, event),
        ),
      roomSound: async () => (await roomSoundFor(origin.home, scope.id, 8000, origin.runtime))?.mixer,
      holdSound: async () => openHoldMusic(8000),
      numbers,
      async resolveLine(target) {
        const row = (await origin.runtime.access.receptionists()).find((r) => r.slug === target && r.state === 'ready');
        if (!row || (await origin.runtime.choose(row.slug, 'channel'))?.adapterId !== PLIVO) return;
        const resolved = await origin.runtime.resolver.get(row.slug, 'channel');
        return resolved.ok && resolved.adapterId === PLIVO ? (resolved.instance as object) : undefined;
      },
      // Read for each call, so a changed voice (or character) is heard on the next call (PANT-2785), and a
      // mixed role speaks in the voice of the assistant this call is recorded with (PANT-3386).
      async tts(contact) {
        const assistant = contact === undefined ? undefined : await wiring.callAssistant(contact);
        const own = await origin.runtime.speech(scope.id, assistant);
        const role = own.ok ? scope.id : await speechRoleOf(origin.runtime, scope.id, origin.line?.account, 'tts');
        const resolved = role === scope.id ? own : await origin.runtime.resolver.get(role, 'tts');
        return resolved.ok ? (resolved.instance as TtsAdapter) : undefined;
      },
      // Read for each call too, so a changed listener is used on the next call (PANT-2932).
      // One that is set but cannot be made refuses the call rather than send its audio elsewhere.
      async stt() {
        const role = await speechRoleOf(origin.runtime, scope.id, origin.line?.account, 'stt');
        if (!(await origin.runtime.choose(role, 'stt'))) return undefined;
        const resolved = await origin.runtime.resolver.get(role, 'stt');
        if (!resolved.ok) throw new Error('stt unavailable');
        return resolved.instance as SttAdapter;
      },
    };
  });
  /** Per open home: the hosted bots of each receptionist, shared by the meetings it is in. */
  const hostedBots = new WeakMap<HomeRuntime, Map<string, HostedBots>>();
  const botsOf = (runtime: HomeRuntime, slug: string): HostedBots => {
    const bySlug = hostedBots.get(runtime) ?? new Map<string, HostedBots>();
    hostedBots.set(runtime, bySlug);
    const bots = bySlug.get(slug) ?? createHostedBots();
    bySlug.set(slug, bots);
    return bots;
  };
  const wiredHosted = meetHostedDescriptor(async (scope) => {
    const origin = made.get(scope);
    if (origin === undefined) throw new Error(`${meetHostedUnwired.id}: it was not created for a receptionist`);
    const { home, runtime } = origin;
    return storedHostedWiring({ home, slug: scope.id as Slug, runtime, bots: botsOf(runtime, scope.id) });
  });
  const wiredBrowser = meetBrowserDescriptor({
    async stt(scope) {
      const origin = made.get(scope);
      if (!origin) return;
      const { home } = origin;
      const { document } = await readReceptionistFile(home, scope.id as Slug, readSettings);
      const mode = meetingsOf(document).hearing;
      if (mode === 'captions') return;
      if (mode === 'stt.google') {
        const key =
          (await origin.runtime.access.secretsFor(scope.id, googleStt).get(LLM_KEY_SECRET)) ??
          (await origin.runtime.access.secretsFor(scope.id, googleLlm).get(LLM_KEY_SECRET));
        const row = await origin.runtime.access.receptionist(scope.id);
        if (!key || !row) throw new Error('Google listening unavailable');
        // People in a meeting think between sentences; the phone's short pause cut them off mid-thought (PANT-4924).
        return googleListening(key, undefined, THINKING_PAUSE_MS);
      }
      // Only an explicit voice runtime selection delegates listening to the runtime.
      const runtime = made.get(scope)?.runtime;
      if (!runtime) return;
      const choice = await runtime.choose(scope.id, 'voice_runtime');
      if (liveRuntimeKind(choice?.adapterId) !== undefined) return 'realtime';
      if (!opts.loadMeetingSpeech || process.env.CARDEA_TEST === '1') return;
      const descriptor = livekitRuntimeDescriptor();
      if (choice?.adapterId !== descriptor.id) return;
      const speechKey = speechKeyOf(choice.settings);
      const key = await runtime.access.secretsFor(scope.id, descriptor).get(speechKey.name);
      if (!key && speechKey.required) return;
      const { meetingSpeech } = await opts.loadMeetingSpeech();
      return meetingSpeech(key, choice.settings);
    },
    async tts(scope) {
      const result = await made.get(scope)?.runtime.resolver.get(scope.id, 'tts');
      return result?.ok ? (result.instance as TtsAdapter) : undefined;
    },
    async resolveVoice(scope) {
      const origin = made.get(scope);
      if (origin === undefined) return undefined;
      const { home, runtime } = origin;
      // A role paired with an assistant speaks with the assistant's voice (PANT-3338).
      const paired = await pairedPresence(home, scope.id);
      const spec =
        paired === undefined
          ? meetingBotVoiceOf(readInstalledCharacter(home, scope.id))
          : meetingBotVoiceFrom(paired.voice);
      if (spec === undefined) return undefined;
      const apiKey = await runtime.access.secretsFor(scope.id, googleSpeech).get(LLM_KEY_SECRET);
      const envFile = writeMeetingBotEnvFile(home, scope.id, apiKey);
      return { ...spec, envFile };
    },
    async camera(scope, mode) {
      const origin = made.get(scope);
      if (origin === undefined) return undefined;
      return meetCameraOf(origin.home, scope.id, mode, (reason, instead) =>
        opts.logger?.warn(
          { receptionist: scope.id, reason, instead },
          instead === 'picture face'
            ? `${LIVE_FACE_ID}: there is no 3D face to draw, so the camera draws the picture face`
            : `${LIVE_FACE_ID}: the live face cannot be drawn, so the camera shows the character's pictures`,
        ),
      );
    },
    onFace(scope, { shown, reason }) {
      if (shown === 'live') opts.logger?.info({ receptionist: scope.id }, `${LIVE_FACE_ID}: the live face is back`);
      else
        opts.logger?.warn(
          { receptionist: scope.id, reason },
          `${LIVE_FACE_ID}: the camera shows the still picture instead of the live face`,
        );
    },
    onJoinError(scope, { errorClass, message }) {
      opts.logger?.warn(
        { receptionist: scope.id, errorClass, error: message },
        'channel.meet-browser: a Google Meet join failed',
      );
    },
    async onChat(scope, id, lines) {
      const origin = made.get(scope);
      if (!origin?.live) return;
      await createMeetingChatServices({ bus: origin.live.bus }).live(origin.home, scope.id as Slug, id, lines);
    },
    subscribeCharacterState(scope, onState) {
      const bus = made.get(scope)?.live?.bus;
      if (bus === undefined) return () => {};
      return followCharacterState(bus, scope.id, onState);
    },
    async cameraCopy(scope) {
      const origin = made.get(scope);
      const media = origin?.live?.media;
      if (!origin || !media) return;
      // The room picture is off unless this receptionist's approved setting asks for it (s20-room-picture).
      const room = await readReceptionistFile(origin.home, scope.id as Slug, readSettings)
        .then(({ document }) => meetingsOf(document).room_picture === 'ask')
        .catch(() => false);
      return media.openSeat(scope.id, 'channel.meet-browser', { room });
    },
    voiceCopy(scope) {
      return made.get(scope)?.live?.media?.openVoice(scope.id, 'channel.meet-browser');
    },
    liveKit(scope) {
      const origin = made.get(scope);
      if (origin === undefined) return undefined;
      const meetings = liveKitMeetings(phoneRooms(origin.runtime, scope.id), {
        setInterval: (fn, ms) => setInterval(fn, ms),
        clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
      });
      return {
        client: talkAssets().client,
        // Checked at each join: only a receptionist whose voice runtime is LiveKit hears a meeting through it.
        async open() {
          const choice = await origin.runtime.choose(scope.id, 'voice_runtime');
          if (choice?.adapterId !== livekitRuntimeDescriptor().id) return undefined;
          return meetings.open();
        },
      };
    },
    roomSound(scope) {
      const origin = made.get(scope);
      if (origin === undefined) return undefined;
      return {
        // Read at each join, so a change of setting holds from the next meeting on.
        async resolve() {
          const bed = await roomSoundFor(origin.home, scope.id, MEET_ROOM_SOUND_RATE, origin.runtime);
          return bed === undefined ? undefined : writeWav(bed.mixer.loop(), MEET_ROOM_SOUND_RATE);
        },
      };
    },
  });
  /** A Plivo-desk carrier wired to one receptionist: its own voice speaks, no shared lines. */
  const desk = (carrier: string) => async (scope: Scope) => {
    const origin = made.get(scope);
    if (!origin) throw new Error(`Unknown ${carrier} scope`);
    const wiring = await wirePhone(scope);
    return {
      ...wiring,
      async resolveLine() {
        return undefined;
      },
      // The voice of the assistant this call is recorded with (PANT-3386).
      async tts(contact?: ContactRef) {
        const assistant = contact === undefined ? undefined : await wiring.callAssistant(contact);
        const resolved = await origin.runtime.speech(scope.id, assistant);
        return resolved.ok ? (resolved.instance as TtsAdapter) : undefined;
      },
    };
  };
  /** The phone agent calls in progress, across a settings change that makes a new adapter instance. */
  const phoneAgentCalls = createPhoneAgentCalls();
  /** One phone agent adapter's wiring: its two public routes, answered by the running service. */
  const phoneAgentWire =
    (adapterId: string): PhoneAgentWire =>
    async (scope, adapter) => {
      const origin = made.get(scope);
      if (origin === undefined || stored === undefined) {
        throw new Error(
          `${adapterId}: phone agent requests are answered by the running service; start it with cardea start.`,
        );
      }
      const receptionist = phoneAgentReceptionist({
        home: origin.home,
        slug: scope.id as Slug,
        runtime: origin.runtime,
        registry,
        settings: stored,
        adapterId,
        ...(origin.live === undefined ? {} : { live: origin.live }),
        ...(opts.logger ? { warn: (message: string) => opts.logger?.warn(message) } : {}),
      });
      return { handlers: phoneAgentCalls.handlers(receptionist, adapter), dispose: receptionist.close };
    };
  const wiredRetell = retellDescriptor(
    phoneAgentWire(retellUnwired.id),
    opts.phoneAgentFetch === undefined ? {} : { fetchImpl: opts.phoneAgentFetch },
  );
  const wiredPlivoAgent = plivoAgentDescriptor(phoneAgentWire(plivoAgentUnwired.id));
  const wired = new Map<AdapterDescriptor<string>, AdapterDescriptor<string>>([
    [phoneTwilioUnwired, wiredPhone],
    [signalWireUnwired, signalWireDescriptor(desk('SignalWire'))],
    [telnyxUnwired, telnyxDescriptor(desk('Telnyx'))],
    [bandwidthUnwired, bandwidthDescriptor(desk('Bandwidth'))],
    [plivoUnwired, wiredPlivo],
    [
      sinchUnwired,
      sinchDescriptor(async (scope) => ({
        ...(await desk('Sinch')(scope)),
        // The Sinch account comes from the receptionist's numbers adapter: one key for both.
        async sinch() {
          const origin = made.get(scope);
          const resolved = await origin?.runtime.resolver.get(origin.line?.account ?? scope.id, 'numbers');
          return resolved?.ok && resolved.adapterId === 'numbers.sinch'
            ? (resolved.instance as SinchNumbers)
            : undefined;
        },
      })),
    ],
    [
      livekitUnwired,
      livekitRuntimeDescriptor({
        phoneFor(scope) {
          const origin = made.get(scope);
          return origin ? phoneRooms(origin.runtime, scope.id) : undefined;
        },
      }),
    ],
    [meetBrowserUnwired, wiredBrowser],
    [meetHostedUnwired, wiredHosted],
    [retellUnwired, wiredRetell],
    [plivoAgentUnwired, wiredPlivoAgent],
  ]);
  const registry: Registry = createRegistry({
    capabilities: opts.capabilities ?? CAPABILITY_IDS,
    // The list holds two channels without wiring; with stored settings to read, they are wired here.
    adapters: (opts.adapters ?? ADAPTERS).map((adapter) =>
      stored === undefined ? adapter : (wired.get(adapter) ?? adapter),
    ),
  });
  const fixed = withFixedSecrets(opts.choose ?? chooseAdapter);

  const open = (home: HomePath, liveSide?: LiveSide): HomeRuntime => {
    const opened = openHomeAccess({ home, env, ...(opts.logger ? { logger: opts.logger } : {}) });
    const access: HomeAccess = {
      ...opened,
      async scopeFor(scopeId, adapter) {
        const scope = await opened.scopeFor(scopeId, adapter);
        made.set(scope, { home, runtime, ...(liveSide === undefined ? {} : { live: liveSide }) });
        return scope;
      },
    };
    // With stored settings, an explicit `choose` (a test seam) still wins.
    const chooser = opts.choose === undefined ? (stored?.chooser(home) ?? createSettingsChooser(home)) : undefined;
    const baseChoose = chooser === undefined ? fixed : withFixedSecrets(chooser.choose);
    const choose = withCharacterVoice(home, baseChoose);
    const voiceChoose = assistantVoiceChoose(home, baseChoose);
    // One resolver holds the role scopes and, beside them, one scope per role and assistant voice (PANT-3386):
    // a mixed role's call speaks in the voice of the assistant it picked, and a call in one voice never retires
    // the instance of a call in another. A voice scope uses its role's settings and secrets.
    const routes = new Map<string, RoutedLine>();
    const resolver = createResolver({
      registry,
      async choose(scopeId, capability) {
        const line = routes.get(scopeId);
        if (!line)
          return isAssistantVoiceScope(scopeId) ? voiceChoose(scopeId, capability) : choose(scopeId, capability);
        const source = await choose(line.account, capability);
        if (source?.adapterId !== line.channel) return null;
        return { ...source, settings: { ...(source.settings as object), numberE164: line.number } };
      },
      drainBeforeReplace: (capability) => capability === 'memory',
      async scopeFor(scopeId, adapter) {
        const line = routes.get(scopeId);
        if (!line)
          return access.scopeFor(isAssistantVoiceScope(scopeId) ? roleOfVoiceScope(scopeId) : scopeId, adapter);
        // Only the channel's credentials follow the account. Storage, speech and screening belong to the destination.
        const target = await access.scopeFor(line.target, adapter);
        const source = await access.scopeFor(line.account, adapter);
        const scope = { ...target, secrets: source.secrets };
        made.set(scope, { home, runtime, line, ...(liveSide ? { live: liveSide } : {}) });
        return scope;
      },
      onSelect: (scopeId, capability, sessionId, adapterId) => {
        if (!isAssistantVoiceScope(scopeId)) access.onSelect(scopeId, capability, sessionId, adapterId);
      },
      onDisposeError: (adapterId, error) => opts.logger?.warn({ err: error, adapterId }, 'adapter dispose failed'),
    });
    const voiceScopes = new Map<string, Set<string>>();
    const live = createLiveMemory(resolver);
    const runtime: HomeRuntime = {
      memory: live.memory,
      access,
      resolver,
      choose,
      async speech(slug, assistant) {
        if (assistant === undefined || assistant === ((await pairedPresence(home, slug))?.assistant ?? slug)) {
          return resolver.get(slug, 'tts');
        }
        if ((await assistantPresence(home, slug, assistant)) === undefined) return resolver.get(slug, 'tts');
        const scopeId = assistantVoiceScope(slug, assistant);
        voiceScopes.set(slug, (voiceScopes.get(slug) ?? new Set()).add(scopeId));
        const own = await resolver.get(scopeId, 'tts');
        if (own.ok) return own;
        // A voice the role's adapter cannot speak leaves the call in the role's own voice, not the carrier's.
        opts.logger?.warn({ slug, assistant, reason: own.reason }, 'assistant voice unavailable; using the role voice');
        return resolver.get(slug, 'tts');
      },
      async release(slug) {
        await resolver.release(slug);
        await Promise.all([...(voiceScopes.get(slug) ?? [])].map((scopeId) => resolver.release(scopeId)));
        voiceScopes.delete(slug);
        await access.release(slug);
      },
      async close() {
        await live.drain();
        await resolver.dispose();
        await chooser?.close();
        await access.close();
      },
    };
    routesByRuntime.set(runtime, routes);
    return runtime;
  };

  const core: AdapterCoreOptions = { registry, choose: fixed, open };
  const wizard: WizardServices = {
    registry,
    secretPresent: (home, key) => secretHeld(home, env, key),
    mnemosyneSpaces: () => mnemosyneSpacesHere(env),
  };
  return {
    registry,
    joinerKinds: opts.joinerKinds ?? buildJoinerKinds,
    ...(opts.addressFetch === undefined ? {} : { addressFetch: opts.addressFetch }),
    ...(stored === undefined ? {} : { stored }),
    services: { ...createAdapterServices(core), wizard },
    open,
    doctor: (home, probeModel) => homeAdapterFindings(core, home, probeModel),
    // Local capture (PANT-2762) transcribes with the same speech adapter as a Meet browser bot.
    async captureSpeech(runtime, slug) {
      if (!opts.loadMeetingSpeech || process.env.CARDEA_TEST === '1') return;
      const choice = await runtime.choose(slug, 'voice_runtime');
      const descriptor = livekitRuntimeDescriptor();
      if (choice?.adapterId !== descriptor.id) return;
      const speechKey = speechKeyOf(choice.settings);
      const key = await runtime.access.secretsFor(slug, descriptor).get(speechKey.name);
      if (!key && speechKey.required) return;
      const { meetingSpeech } = await opts.loadMeetingSpeech();
      return meetingSpeech(key, choice.settings);
    },
    // The same settings and key as Talk by voice's local pair, whichever block holds them.
    async voiceSpeech(home, runtime, slug) {
      if (!opts.loadMeetingSpeech || stored === undefined || process.env.CARDEA_TEST === '1') return;
      const raw = await storedVoiceSettings({ home, slug, runtime, registry, settings: stored });
      if (raw === undefined) return;
      const descriptor = livekitRuntimeDescriptor();
      const speechKey = speechKeyOf(raw.settings);
      const key = await runtime.access.secretsFor(slug, descriptor).get(speechKey.name);
      if (!key && speechKey.required) return;
      const { meetingSpeech } = await opts.loadMeetingSpeech();
      return meetingSpeech(key, raw.settings);
    },
  };
}

/** The connected channels as `status` and `doctor` show them. */
const channelRows = (connected: ConnectedSide) =>
  connected.views().map(({ slug, channels }) => ({
    slug: slug as string,
    channels: channels.map(({ id, state, reason, audience }) => ({
      adapter: id,
      state,
      ...(state === 'running' &&
      audience === 'operator_only' &&
      typeof connected.get(slug)?.instance(id)?.notify === 'function'
        ? { notify: true }
        : {}),
      ...(reason === undefined ? {} : { reason }),
    })),
  }));
