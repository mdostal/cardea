// Shared set-up for the recording tests (s1-recording-minimum): a home made by the real create
// path with the recording default set through the real settings service, the receptionist's
// recording wired as the composition root wires it (sessions, the caller's control with its audit
// row, the host hooks), a fake carrier recorder, and the phone channel on a fake carrier.
// Everything is a fake: no carrier, no model, no network. Placeholder names and fictional numbers.
import { firstNumberLimits, type LlmAdapter, type RecordingControl } from '@cardea/conversation';
import { createPhoneTwilioChannel, PHONE_TWILIO_ID } from '../../src/adapters/channel/phone-twilio/adapter.js';
import { PhoneTwilioSettingsSchema } from '../../src/adapters/channel/phone-twilio/settings.js';
import type { TwilioHttpClient } from '../../src/adapters/numbers/twilio/client.js';
import {
  CARRIER_SPEECH_CAPABILITIES,
  createCarrierSpeechRuntime,
} from '../../src/adapters/voice-runtime/carrier-speech/runtime.js';
import { createConversationHost } from '../../src/channels/host.js';
import { scriptedLlm } from '../../src/channels/scripted.js';
import type { OutcomeSink } from '../../src/contracts/index.js';
import { phoneWiring } from '../../src/phone/wiring.js';
import {
  type CallRecorder,
  carrierStopReporter,
  createHostRecording,
  createOperatorRecordingStart,
  createOperatorRecordingStop,
  createRecordingControl,
  createRecordingSessions,
  type HostRecording,
  type RecordingChange,
  type RecordingSessions,
  readRecordingPolicy,
  writeRecordingAudit,
} from '../../src/recording/index.js';
import { createSafetyFactories } from '../../src/safety/factories.js';
import { type ReceptionistStore, ReceptionistStores } from '../../src/store/receptionist-store.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { baseConfig } from '../screening/fixtures.js';
import { CLI, type SettingsHome, settingsHome } from '../settings/helpers.js';
import { onCleanup, slug } from '../store/fixtures.js';
import { FakeCarrier, TEST_AUTH_TOKEN, TEST_PUBLIC_URL } from '../support/fake-carrier.js';
import { fakeClock } from '../support/scripted-conversation.js';

export const STUDIO = slug('studio');

/**
 * A carrier recorder that records what was asked of it. `failStop: true` fails every stop;
 * `failStops: n` fails the first n stops only.
 */
export function fakeRecorder(behaviour: { failStart?: boolean; failStop?: boolean; failStops?: number } = {}) {
  const started: string[] = [];
  const stopped: { call: string; recordingId: string }[] = [];
  const recorder: CallRecorder = {
    async start(call) {
      started.push(call);
      if (behaviour.failStart) throw new Error('the carrier said no');
      return { recordingId: `RE${String(started.length).padStart(4, '0')}fixture` };
    },
    async stop(call, recordingId) {
      stopped.push({ call, recordingId });
      if (behaviour.failStop || stopped.length <= (behaviour.failStops ?? 0)) throw new Error('the carrier said no');
    },
  };
  return { recorder, started, stopped };
}

export type FakeRecorder = ReturnType<typeof fakeRecorder>;

/** A fake of the carrier's HTTP API for call recordings: start (create) and stop (update). */
export function fakeRecordingHttp(errors: { start?: number; stop?: number } = {}) {
  const requests: { method: string; path: string; data: Record<string, unknown> }[] = [];
  const http: TwilioHttpClient = {
    async request(req) {
      const path = new URL(req.uri).pathname;
      requests.push({ method: req.method.toUpperCase(), path, data: { ...((req.data as object) ?? {}) } });
      const start = /\/Calls\/[^/]+\/Recordings\.json$/.test(path);
      const status = start ? errors.start : errors.stop;
      if (status !== undefined) {
        return {
          statusCode: status,
          body: JSON.stringify({ code: status * 100, message: 'refused by the fixture', status }),
          headers: {},
        };
      }
      const sid = start ? 'RE00000000000000000000000000000001' : (path.split('/').at(-1) ?? '').replace(/\.json$/, '');
      return {
        statusCode: start ? 201 : 200,
        body: JSON.stringify({ sid, status: start ? 'in-progress' : 'stopped' }),
        headers: {},
      };
    },
  };
  return { http, requests };
}

export interface AuditEntry {
  kind: string;
  actor: string;
  session_id: string | null;
  from_value: string | null;
  to_value: string | null;
  reason: string | null;
  surface: string | null;
}

export interface RecordingHome {
  h: SettingsHome;
  store: ReceptionistStore;
  /** Sets the stored recording default through the settings service: `true`, `false` or `unset`. */
  setAudio(value: 'true' | 'false' | 'unset'): Promise<void>;
  /** Every `recording_state_changed` row of the receptionist, oldest first. */
  recordingAudit(): Promise<AuditEntry[]>;
  /** Every `recording_carrier_stop` row of the receptionist, oldest first. */
  carrierAudit(): Promise<AuditEntry[]>;
  /** Every audit row of the receptionist: kinds only. */
  auditKinds(): Promise<string[]>;
  /** Every column of every audit row, for a check that none holds text. */
  auditRows(): Promise<Record<string, unknown>[]>;
}

/** An initialised home with the receptionist `studio`, its file open. */
export async function recordingHome(): Promise<RecordingHome> {
  const h = await settingsHome();
  const registry = await openSystemStore(h.home);
  const stores = new ReceptionistStores(h.home, registry);
  onCleanup(async () => {
    await stores.closeAll();
    await registry.close();
  });
  const store = await stores.get(STUDIO);
  return {
    h,
    store,
    async setAudio(value) {
      const result = await h.service.setSetting(
        h.home,
        { slug: STUDIO, key: 'recording.audio_default', value },
        { ...CLI, confirmedVia: 'prompt' },
      );
      if (!result.ok) throw new Error(result.reason);
    },
    recordingAudit: () =>
      store.all<AuditEntry>(
        `select kind, actor, session_id, from_value, to_value, reason, surface from audit_log
           where kind = 'recording_state_changed' order by rowid`,
      ),
    carrierAudit: () =>
      store.all<AuditEntry>(
        `select kind, actor, session_id, from_value, to_value, reason, surface from audit_log
           where kind = 'recording_carrier_stop' order by rowid`,
      ),
    auditKinds: async () =>
      (await store.all<{ kind: string }>('select kind from audit_log order by rowid')).map((row) => row.kind),
    auditRows: () => store.all<Record<string, unknown>>('select * from audit_log order by rowid'),
  };
}

export interface Wired {
  sessions: RecordingSessions;
  recording: HostRecording;
  /** The caller's control, counted: every `stop` the host asked for. */
  callerStops: string[];
  /** Every real change of recording state, as the event stream would be told. */
  changes: RecordingChange[];
  operatorStop: ReturnType<typeof createOperatorRecordingStop>;
  /** The operator's start, announcing through `announced`. */
  operatorStart: ReturnType<typeof createOperatorRecordingStart>;
  /** Every announcement the operator's start spoke, as it was spoken. */
  announced: { sessionId: string; line: string }[];
  /** Runs when an announcement is spoken, before the recorder is asked; may throw like a closed call. */
  onAnnounce?: (sessionId: string) => void | Promise<void>;
  warnings: string[];
  /** Also tells `listener` of every change, as the composition root tells the event stream. */
  listen(listener: (change: RecordingChange) => void): void;
}

export type PathName = 'phone' | 'console' | 'livekit';

const PATHS: Record<PathName, { channelId: string; runtimeAudioRecording: boolean }> = {
  phone: { channelId: PHONE_TWILIO_ID, runtimeAudioRecording: CARRIER_SPEECH_CAPABILITIES.audioRecording },
  // The console has no voice runtime at all.
  console: { channelId: 'channel.console', runtimeAudioRecording: false },
  livekit: { channelId: 'channel.local', runtimeAudioRecording: false },
};

/** The receptionist's recording as the composition root wires it: policy from its file, audit rows into its file. */
export function wireRecording(
  home: RecordingHome,
  path: PathName,
  recorder?: CallRecorder,
  runtimeAudioRecording = PATHS[path].runtimeAudioRecording,
  /** The waits before each further try of a failed carrier stop; none by default, so a test never waits. */
  stopRetryDelaysMs: readonly number[] = [],
): Wired {
  const warnings: string[] = [];
  const changes: RecordingChange[] = [];
  const callerStops: string[] = [];
  const audit = (change: RecordingChange) => writeRecordingAudit(home.store, home.store.receptionistId, change);
  const listeners: ((change: RecordingChange) => void)[] = [];
  const onChange = (change: RecordingChange) => {
    changes.push(change);
    for (const listener of listeners) listener(change);
  };
  const sessions = createRecordingSessions({
    warn: (_error, message) => warnings.push(message),
    onCarrierStop: carrierStopReporter({ audit, onChange }),
    stopRetryDelaysMs,
  });
  const control = createRecordingControl({ sessions, reason: 'caller_request', audit, onChange });
  const counted: RecordingControl = Object.freeze({
    stop(sessionId: string) {
      callerStops.push(sessionId);
      return control.stop(sessionId);
    },
  });
  const recording = createHostRecording({
    receptionist: STUDIO,
    policy: () => readRecordingPolicy(home.store),
    channelId: PATHS[path].channelId,
    runtimeAudioRecording,
    sessions,
    callerStop: counted,
    ...(recorder ? { recorder } : {}),
    warn: (_error, message) => warnings.push(message),
  });
  const announced: Wired['announced'] = [];
  const wired: Wired = {
    sessions,
    recording,
    callerStops,
    changes,
    operatorStop: createOperatorRecordingStop({ sessions, audit, onChange }),
    operatorStart: createOperatorRecordingStart({
      sessions,
      audit,
      onChange,
      audioStarter: (sessionId) => recording.audioStarter(sessionId),
      async announce(sessionId, line, after) {
        announced.push({ sessionId, line });
        await wired.onAnnounce?.(sessionId);
        return after();
      },
      warn: (_error, message) => warnings.push(message),
    }),
    announced,
    warnings,
    listen: (listener) => void listeners.push(listener),
  };
  return wired;
}

type OutcomeEntry = Parameters<OutcomeSink['record']>[0];

/** The phone channel on a fake carrier, with the receptionist's recording wired into the host and the channel. */
export function recordingPhoneRig(wired: Wired, llm: LlmAdapter = scriptedLlm([])) {
  const time = fakeClock();
  const config = baseConfig();
  const outcomes: OutcomeEntry[] = [];
  const warnings: string[] = [];
  const runtime = createCarrierSpeechRuntime({ clock: time.clock, timers: time.timers });
  const safety = createSafetyFactories({
    limits: firstNumberLimits,
    clock: time.clock,
    secrets: () => [TEST_AUTH_TOKEN],
  });
  let nextId = 0;
  const host = createConversationHost({
    loadConfig: async () => config,
    llm: async () => llm,
    clock: time.clock,
    newId: () => `phone-${String(++nextId).padStart(4, '0')}`,
    outcomeSink: {
      async record(entry) {
        outcomes.push(entry);
      },
    },
    guardFactory: safety.guardFactory,
    monitorFactory: safety.monitorFactory,
    limits: firstNumberLimits,
    recording: wired.recording,
  });
  const channel = createPhoneTwilioChannel({
    settings: PhoneTwilioSettingsSchema.parse({}),
    authToken: async () => TEST_AUTH_TOKEN,
    ...phoneWiring({
      settings: {
        publicBaseUrl: async () => TEST_PUBLIC_URL,
        contactSalt: async () => 'recording-test-salt',
        screening: async () => config,
      },
      runtime,
      recording: wired.recording,
      clock: time.clock,
      timers: time.timers,
      log: { warn: (_fields, msg) => warnings.push(msg) },
    }),
  });
  const abort = new AbortController();
  const running = channel.run(host, abort.signal);
  onCleanup(async () => {
    await channel.stop();
    abort.abort();
    await running;
  });
  return { channel, carrier: new FakeCarrier({ handlers: channel.routeHandlers }), config, outcomes, warnings };
}
