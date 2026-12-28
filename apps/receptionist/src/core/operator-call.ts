// Opens what a call to the operator runs on (PANT-3665, D141): the line it goes out on, the role that holds it, and
// the talk. The talk always goes through a listener, a model and a voice in turn, whatever the line's
// receptionist uses for callers, because code has to stand between the voice and the model. It runs in the
// receptionist runtime's trial mode, which reads and writes nothing of any caller and has no live side.
import type { AdapterDescriptor, Registry, SttAdapter, TtsAdapter } from '@cardea/conversation';
import { PLIVO } from '../adapters/channel/phone-plivo/adapter.js';
import { hearsPhone } from '../adapters/channel/phone-plivo/listening.js';
import { speaksOnPhone } from '../adapters/channel/phone-plivo/voice.js';
import type { PlivoNumbers } from '../adapters/numbers/plivo/adapter.js';
import {
  CARRIER_SPEECH_RUNTIME_ID,
  createCarrierSpeechRuntime,
} from '../adapters/voice-runtime/carrier-speech/runtime.js';
import { roleAudienceOf } from '../assistants/audience.js';
import { deriveContactId } from '../contracts/index.js';
import type { HomePath } from '../home/resolve.js';
import type { Logger } from '../log/logger.js';
import {
  createOperatorTalk,
  OPERATOR_CALL_LIMITS,
  OPERATOR_CALL_RUN,
  type OperatorTalk,
} from '../operator-call/run.js';
import { createOperatorCalls, type OperatorCallDeps, type OperatorCalls } from '../operator-call/service.js';
import { lines, type PhoneEntry } from '../phone/lines.js';
import { PUBLIC_BASE_URL_KEY, readInstallSetting, speechRoleOf } from '../phone/stored.js';
import { publicRoutePath } from '../public/route-grammar.js';
import { characterPartLines } from '../screening/character-part.js';
import { bookingOf } from '../settings/schema.js';
import { SETUP_HELPER_SLUG } from '../setup-chat/helper.js';
import { readReceptionistFile } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import type { HomeRuntime } from './adapters.js';
import { openReceptionistRuntime, type StoredSettingsAccess } from './receptionist-runtime.js';

const SPEECH_KEY = 'DEEPGRAM_API_KEY';

export interface OperatorCallSideDeps {
  home: HomePath;
  /** The service's open home, opened on first use. */
  runtime(): HomeRuntime;
  mechanism: { registry: Registry; stored?: StoredSettingsAccess };
  logger: Logger;
}

const instanceOf = async <T>(resolved: Promise<{ ok: boolean }>): Promise<T | undefined> => {
  const found = (await resolved.catch(() => ({ ok: false }))) as { ok: boolean; instance?: unknown };
  return found.ok ? (found.instance as T) : undefined;
};

export function createOperatorCallSide(deps: OperatorCallSideDeps): OperatorCalls {
  const { home, mechanism, logger } = deps;
  const clock = { now: () => Date.now() };
  const warn = (error: unknown, message: string) => logger.warn({ err: error }, message);

  /** Roles that may hold the call, the inside ones first. */
  const roles = async (): Promise<string[]> => {
    const ready = (await deps.runtime().access.receptionists())
      .filter((row) => row.state === 'ready' && row.slug !== SETUP_HELPER_SLUG)
      .map((row) => row.slug);
    const inside = await Promise.all(ready.map(async (slug) => (await roleAudienceOf(home, slug)) === 'inside'));
    return [...ready.filter((_, i) => inside[i]), ...ready.filter((_, i) => !inside[i])];
  };

  /** The line a role calls from: the one it answers, otherwise the first. */
  const lineOf = (own: readonly PhoneEntry[], role: string | undefined) =>
    own.find((one) => one.target === role) ?? own[0];
  const accountOf = async (role: string) =>
    lineOf(
      (await lines(home)).filter((one) => one.channel === PLIVO),
      role,
    )?.account;

  /** The role's listener, or without one the listener of the number it calls from, as on any call (PANT-3689). */
  async function listenerOf(role: string): Promise<{ chosen: boolean; stt?: SttAdapter }> {
    const runtime = deps.runtime();
    const from = await speechRoleOf(runtime, role, await accountOf(role), 'stt');
    if (!(await runtime.choose(from, 'stt'))) return { chosen: false };
    const stt = await instanceOf<SttAdapter>(runtime.resolver.get(from, 'stt'));
    return stt === undefined ? { chosen: true } : { chosen: true, stt };
  }

  /** The role's voice, or without one the voice of the number it calls from. */
  async function voiceOf(role: string): Promise<TtsAdapter | undefined> {
    const runtime = deps.runtime();
    const own = await instanceOf<TtsAdapter>(runtime.speech(role));
    if (own !== undefined) return own;
    const from = await speechRoleOf(runtime, role, await accountOf(role), 'tts');
    return from === role ? undefined : instanceOf<TtsAdapter>(runtime.resolver.get(from, 'tts'));
  }

  /** What this role lacks to hold the call by listener, model and voice, in plain words. */
  async function lacks(role: string, line: PhoneEntry): Promise<string | undefined> {
    const runtime = deps.runtime();
    const plivo = mechanism.registry.get(PLIVO) as AdapterDescriptor<string>;
    const key = await runtime.access.secretsFor(line.account, plivo).get(SPEECH_KEY);
    const missing: string[] = [];
    if ((await instanceOf(runtime.resolver.get(role, 'llm'))) === undefined) missing.push('a model');
    const listener = await listenerOf(role);
    if (listener.chosen) {
      const { stt } = listener;
      if (stt === undefined || !hearsPhone(stt)) missing.push('a listener (speech to text) that hears a phone line');
    } else if (key === undefined) missing.push('a listener (speech to text)');
    const tts = await voiceOf(role);
    if (key === undefined && (tts === undefined || !speaksOnPhone(tts))) missing.push('a voice (text to speech)');
    return missing.length === 0
      ? undefined
      : `${role} cannot hold this call yet. It still needs ${missing.join(' and ')}. Choose it under Settings, also when callers hear a speech-to-speech voice.`;
  }

  const plan: OperatorCallDeps['plan'] = async (phone) => {
    const runtime = deps.runtime();
    const own = (await lines(home)).filter((one) => one.channel === PLIVO);
    const able = await roles();
    const role = phone.role ?? undefined;
    if (role !== undefined && !able.includes(role)) return { missing: `${role} is not ready. Choose who calls you.` };
    if (own.length === 0) return { missing: 'Connect a Plivo number first. Cardea calls you from it.' };
    const inside = able[0] !== undefined && (await roleAudienceOf(home, able[0])) === 'inside' ? able[0] : undefined;
    const holder = role ?? inside ?? own[0]?.target ?? undefined;
    const line = lineOf(own, holder);
    if (holder === undefined || line === undefined) return { missing: 'No receptionist is ready to call you.' };
    const base = (await readInstallSetting(home, PUBLIC_BASE_URL_KEY))?.replace(/\/+$/, '');
    if (!base?.startsWith('https://'))
      return { missing: 'Cardea has no public address yet, so a call cannot reach it.' };
    const numbers = await runtime.resolver.get(line.account, 'numbers').catch(() => undefined);
    if (numbers?.ok !== true || numbers.adapterId !== 'numbers.plivo') {
      return { missing: 'The Plivo account of the number cannot be opened. Check its keys.' };
    }
    const missing = await lacks(holder, line);
    if (missing !== undefined) return { missing };
    const { stored } = mechanism;
    if (stored === undefined) return { missing: 'No receptionist is ready to call you.' };
    const document = await readReceptionistFile(home, holder as Slug, (store) => stored.document(store));
    return {
      role: holder,
      zone: bookingOf(document as Parameters<typeof bookingOf>[0]).time_zone,
      line: {
        number: line.number,
        answerUrl: base + publicRoutePath('http', line.route, 'operator'),
        numbers: numbers.instance as PlivoNumbers,
      },
    };
  };

  return createOperatorCalls({
    home,
    clock,
    warn,
    plan,
    async open(role, talk) {
      const { stored, registry } = mechanism;
      if (stored === undefined) throw new Error('No stored settings');
      const runtime = deps.runtime();
      let made: OperatorTalk | undefined;
      let greeting: string;
      const speech = createCarrierSpeechRuntime({
        clock,
        timers: {
          setInterval: (fn, ms) => setInterval(fn, ms),
          clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
        },
        interruptible: true,
        log: { warn: (fields, message) => logger.warn(fields, message) },
      });
      const receptionist = await openReceptionistRuntime({
        home,
        slug: role as Slug,
        runtime,
        registry,
        settings: stored,
        path: {
          channelId: PLIVO,
          audience: 'guests',
          runtimeId: CARRIER_SPEECH_RUNTIME_ID,
          runtimeAudioRecording: false,
        },
        limits: OPERATOR_CALL_LIMITS,
        clock,
        warn,
        trial: {
          persona: () => ({}),
          run: async () => {
            if (made === undefined) throw new Error('The talk is not ready');
            return made.run;
          },
        },
      });
      try {
        const worn = await receptionist.screening();
        const manner = worn.characterPersona?.manner;
        made = createOperatorTalk({
          ...talk,
          name: worn.assistantName ?? worn.receptionistName,
          manner: [
            ...(worn.characterPersona?.bio === undefined ? [] : [`Who you are: ${worn.characterPersona.bio}`]),
            ...(worn.persona?.tone === undefined ? [] : [`Your tone: ${worn.persona.tone}`]),
            ...characterPartLines(manner, worn.persona?.tone !== undefined),
          ],
        });
        greeting = made.opening;
      } catch (error) {
        await receptionist.close();
        throw error;
      }
      return {
        // Of a kind of its own and a fixed value, never the number: nobody who calls in can be taken for it.
        contact: { contactId: deriveContactId(receptionist.salt, 'operator', 'operator'), assurance: 'verified' },
        greeting,
        host: { begin: (init) => receptionist.host.begin({ ...init, intake: OPERATOR_CALL_RUN }) },
        runtime: speech,
        // Read when the talk starts, as on any call; without one the line's own speech hears and speaks.
        stt: async () => {
          const { chosen, stt } = await listenerOf(role);
          if (chosen && stt === undefined) throw new Error('stt unavailable');
          return stt;
        },
        tts: () => voiceOf(role),
        async close() {
          await speech.dispose();
          await receptionist.close();
        },
      };
    },
  });
}
