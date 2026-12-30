// S18.90 and S18.91 (s18-phone-sit-in, PANT-3356): the inside assistant on a phone call Cardea put through to the
// operator. No carrier has a passing listening proof yet, so the shipped table offers the companion on no call; a
// stand-in proof shows what a carrier gets once its proof passes: the caller hears the notice before the operator's
// phone rings, the call is transcribed from then on, and only lines said while the operator is on the call reach the
// inside step, whose notes go to the operator alone. Fake carrier, fake model and placeholder data only.
import { readFileSync } from 'node:fs';
import type { LlmRequest } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { scriptedLlm } from '../../src/channels/scripted.js';
import { createInsideStep, type KeptNote, type NoticeAnswer } from '../../src/meetings/companion/notice.js';
import {
  COMPANION_LISTEN_PROOFS,
  type CompanionCall,
  companionNoticeLine,
  companionProven,
  createPhoneCompanion,
  type ListenProof,
} from '../../src/phone/companion-phone.js';
import { fixtureDecisions, phoneRig } from '../adapters/phone/helpers.js';
import { contextText, fakeModel, fakeTimers } from '../companion/rig.js';
import { type FakeCall, findAll } from '../support/fake-carrier.js';
import { FAKE_CALLER, FAKE_NUMBER } from '../support/fake-relay.js';

const CARRIERS = ['channel.phone-twilio', 'channel.phone-plivo', 'channel.phone-telnyx'] as const;
const CALLER_LINES = [
  'Hello, my name is Riley Sample.',
  'I am calling from Example Publishing.',
  'We have another phase of our current book design project, starting next month.',
];
const BRIEF = ['Example Publishing signed the cover work in 2026.', 'Their print deadline is 14 May.'];
const ASSISTANT = 'Juniper';

/** The shipped proofs with one carrier's proof passed: the stand-in for a live run. */
const passed = (carrier: string): Record<string, ListenProof> => ({
  ...COMPANION_LISTEN_PROOFS,
  [carrier]: { ...(COMPANION_LISTEN_PROOFS[carrier] as ListenProof), proven: true },
});

/** A model that, once the print date comes up on the call, notes the deadline from the brief. */
function deadlineModel(req: LlmRequest<unknown>): NoticeAnswer {
  const text = contextText(req);
  const said = [...text.matchAll(/^\[t\d+\] (.*)$/gm)].map((m) => m[1]?.toLowerCase() ?? '');
  const line = /^\[(b\d+)\] Brief: .*print deadline/m.exec(text);
  if (line === null || !said.some((s) => s.includes('print'))) return { notes: [] };
  return { notes: [{ kind: 'fact', text: 'Their print deadline is 14 May.', sources: [line[1] ?? ''] }] };
}

function companionRig(opts: { proofs?: Record<string, ListenProof>; enabled?: boolean; assistant?: boolean } = {}) {
  const timers = fakeTimers();
  const model = fakeModel(deadlineModel);
  const notes: KeptNote[] = [];
  const stops: string[] = [];
  const started: CompanionCall[] = [];
  const companion = createPhoneCompanion({
    carrier: 'channel.phone-twilio',
    ...(opts.proofs === undefined ? {} : { proofs: opts.proofs }),
    enabled: () => opts.enabled ?? true,
    assistant: async () => (opts.assistant === false ? undefined : { name: ASSISTANT }),
    async step(call) {
      started.push(call);
      return createInsideStep({
        llm: model,
        timers,
        sources: { brief: BRIEF, agenda: [], knowledge: [] },
        // The operator's private destination, standing in for deps.privateNote.
        onNote: (note) => notes.push(note),
        onDrop: () => {},
        onStop: (reason) => stops.push(reason ?? 'stopped'),
      });
    },
  });
  return { companion, timers, model, notes, stops, started };
}

async function forwardedCall(companion: ReturnType<typeof companionRig>['companion']) {
  const rig = phoneRig({
    llm: scriptedLlm(await fixtureDecisions('fit-forward.convo.yaml')),
    settings: { numberE164: FAKE_NUMBER },
    companion,
  });
  const call = await rig.carrier.call({ from: FAKE_CALLER });
  await call.connect();
  await call.say(...CALLER_LINES);
  await call.sessionEnded();
  return { rig, call };
}

/** The names of the verbs Cardea answered the forward with, in order. */
const verbs = (call: FakeCall): string[] => call.answer?.twiml?.children.map((node) => node.name) ?? [];

describe('S18.90: no passing proof, no companion', () => {
  it('the shipped table proves no carrier, and a mechanism that is not built is never offered', () => {
    for (const carrier of CARRIERS) {
      expect(COMPANION_LISTEN_PROOFS[carrier]?.proven).toBe(false);
      expect(companionProven(carrier)).toBe(false);
    }
    expect(companionProven('channel.phone-sinch')).toBe(false);
    // Plivo and Telnyx have no mechanism in Cardea: a proof marked passed does not change that.
    expect(companionProven('channel.phone-plivo', passed('channel.phone-plivo'))).toBe(false);
    expect(companionProven('channel.phone-telnyx', passed('channel.phone-telnyx'))).toBe(false);
    expect(companionProven('channel.phone-twilio', passed('channel.phone-twilio'))).toBe(true);
  });

  it('every carrier has its proof in docs/live-checks.yaml, not run', () => {
    const ledger = parse(readFileSync(new URL('../../../../docs/live-checks.yaml', import.meta.url), 'utf8')) as {
      checks: { id: string; status: string; date: unknown; evidence: unknown; tickets: string[] }[];
    };
    for (const carrier of CARRIERS) {
      const id = COMPANION_LISTEN_PROOFS[carrier]?.liveCheck;
      const check = ledger.checks.find((c) => c.id === id);
      expect(check, `${carrier}: ${id}`).toMatchObject({ status: 'not_run', date: null, evidence: null });
      expect(check?.tickets).toContain('PANT-3356');
    }
  });

  const plain: { case: string; opts: Parameters<typeof companionRig>[0] }[] = [
    { case: 'the shipped proofs, setting on', opts: {} },
    { case: 'a passing proof, setting off', opts: { proofs: passed('channel.phone-twilio'), enabled: false } },
    {
      case: 'a passing proof, no inside assistant',
      opts: { proofs: passed('channel.phone-twilio'), assistant: false },
    },
  ];
  for (const each of plain) {
    it(`${each.case}: the forward is a plain dial, with no notice and no transcription`, async () => {
      const rig = companionRig(each.opts);
      const { rig: phone, call } = await forwardedCall(rig.companion);
      expect(verbs(call)).toEqual(['Dial']);
      expect(call.answer?.body).not.toContain(ASSISTANT);
      expect(rig.started).toEqual([]);
      const operator = await call.operator({ kind: 'accept' });
      expect(operator.bridged).toBe(true);
      await phone.stop();
    });
  }
});

describe('S18.91: the caller hears the notice first, and notes reach the operator', () => {
  /** The carrier posts one transcription event for the call to the hook Cardea gave it. */
  const transcribe = (
    phone: ReturnType<typeof phoneRig>,
    call: FakeCall,
    url: string,
    track: 'inbound_track' | 'outbound_track',
    text: string,
    final = true,
  ) =>
    phone.carrier.postTo(url, {
      CallSid: call.callSid,
      TranscriptionSid: 'transcription-fixture-0001',
      TranscriptionEvent: 'transcription-content',
      Track: track,
      Final: String(final),
      TranscriptionData: JSON.stringify({ transcript: text, confidence: 0.9 }),
    });

  it('the notice plays before the transcription starts and before the operator is dialled', async () => {
    const rig = companionRig({ proofs: passed('channel.phone-twilio') });
    const { rig: phone, call } = await forwardedCall(rig.companion);
    expect(verbs(call)).toEqual(['Say', 'Start', 'Dial']);
    const [say, start] = call.answer?.twiml?.children ?? [];
    expect(say?.text).toBe(companionNoticeLine(ASSISTANT));
    expect(say?.text).toBe(
      `An automated note-taker, ${ASSISTANT}, will listen to this call and take private notes for the person you called.`,
    );
    const transcription = start && findAll(start, 'Transcription')[0];
    expect(transcription?.attrs).toMatchObject({ track: 'both_tracks' });
    expect(transcription?.attrs.statusCallbackUrl).toBe(`${phone.carrier.hookUrl('companion')}?call=${call.callSid}`);
    // The whisper still runs on the operator's leg; the assistant says nothing to anyone.
    expect(call.dial?.number.attrs.url).toContain('/whisper?call=');
    expect(rig.started).toHaveLength(1);
    await phone.stop();
  });

  it('lines said while the operator is on the call reach the inside step, and its note reaches the operator', async () => {
    const rig = companionRig({ proofs: passed('channel.phone-twilio') });
    const { rig: phone, call } = await forwardedCall(rig.companion);
    const twiml = call.answer?.twiml;
    const url = (twiml && findAll(twiml, 'Transcription')[0]?.attrs.statusCallbackUrl) ?? '';
    const settle = async () => {
      await rig.companion.settle();
      rig.timers.advance(2_500);
      await rig.companion.settle();
    };

    // Before the operator presses 1 nothing is heard: the operator is not on the call yet.
    expect(
      (await transcribe(phone, call, url, 'inbound_track', 'Is anyone there? The print run matters.')).status,
    ).toBe(204);
    await settle();
    expect(rig.model.calls).toHaveLength(0);

    expect((await call.operator({ kind: 'accept' })).bridged).toBe(true);
    // A partial line is dropped; final lines from both tracks are heard.
    await transcribe(phone, call, url, 'inbound_track', 'We need the print', false);
    await transcribe(phone, call, url, 'outbound_track', 'Thanks for calling, how can I help?');
    await transcribe(phone, call, url, 'inbound_track', 'We need the print files soon.');
    await settle();

    expect(rig.notes.map((note) => note.text)).toEqual(['Their print deadline is 14 May.']);
    expect(rig.notes[0]?.sources).toEqual([{ kind: 'brief', ref: 'b2', text: BRIEF[1] }]);
    const heard = contextText(rig.model.calls.at(-1) as LlmRequest<unknown>);
    expect(heard).toContain('Operator: Thanks for calling, how can I help?');
    expect(heard).toContain('Caller: We need the print files soon.');
    expect(heard).not.toContain('Is anyone there?');
    expect(heard).not.toMatch(/We need the print$/m);

    // The call ends: the step stops and later events are ignored.
    await call.bridgedCallEnds();
    await settle();
    expect(rig.stops).toHaveLength(1);
    const calls = rig.model.calls.length;
    expect((await transcribe(phone, call, url, 'inbound_track', 'One more print question.')).status).toBe(204);
    await settle();
    expect(rig.model.calls).toHaveLength(calls);
    await phone.stop();
  });

  it('a forward the operator declines stops the companion before anything is heard', async () => {
    const rig = companionRig({ proofs: passed('channel.phone-twilio') });
    const { rig: phone, call } = await forwardedCall(rig.companion);
    const operator = await call.operator({ kind: 'decline', digit: '2' });
    expect(operator.bridged).toBe(false);
    await rig.companion.settle();
    expect(rig.stops).toHaveLength(1);
    expect(rig.notes).toEqual([]);
    await phone.stop();
  });

  it('a carrier with no built mechanism gets a plain dial even with a stand-in proof', async () => {
    // The Twilio channel reads its own entry only; another carrier's passing proof gives it nothing.
    const rig = companionRig({ proofs: passed('channel.phone-plivo') });
    const { rig: phone, call } = await forwardedCall(rig.companion);
    expect(verbs(call)).toEqual(['Dial']);
    await phone.stop();
  });
});
