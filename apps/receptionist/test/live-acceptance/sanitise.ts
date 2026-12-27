// Turns what the recording proxy saw on a `scripts/live-acceptance` run into a carrier fixture
// (PANT-2788). Only the shape is kept: which callback, which path, which form fields. Real numbers become
// 555 placeholders, call ids become zero ids, route ids become `<route>`, and what was said is dropped.
// Nothing in a fixture names a person, a number or an account.
import type { Recorded } from './proxy.js';

/** A carrier callback kind, by the path it arrived on. */
export type FixtureKind =
  'answer' | 'redirect' | 'getinput' | 'confirm' | 'dial-event' | 'dial-action' | 'hangup' | 'stream' | 'phones-quiet';

export interface FixtureCallback {
  kind: FixtureKind;
  to: Recorded['to'];
  path: string;
  /** Field name to sanitised value; field names are kept exactly as the carrier sent them. */
  params: Record<string, string>;
  headers: string[];
}

export interface CarrierFixture {
  v: 1;
  carrier: 'plivo';
  /** The day of the run (YYYY-MM-DD). */
  date: string;
  callbacks: FixtureCallback[];
}

/** The fields whose values are what someone said or an account's own id; they are always dropped. */
const DROPPED = new Set([
  'Speech',
  'UnstableSpeech',
  'Digits',
  'DialDigitsMatch',
  'ParentAuthID',
  'AccountID',
  'AuthID',
]);
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

export function kindOf(r: Pick<Recorded, 'to' | 'path' | 'socket'>): FixtureKind {
  const last = r.path.split('/').filter(Boolean).at(-1) ?? '';
  if (r.socket) return 'stream';
  if (r.to === 'phones') {
    if (last === 'heard') return 'getinput';
    if (last === 'quiet') return 'phones-quiet';
    return last === 'hangup' ? 'hangup' : 'answer';
  }
  if (last === 'voice') return 'answer';
  if (last === 'action') return 'redirect';
  if (last === 'confirm') return 'confirm';
  if (last === 'dial') return 'dial-event';
  if (last === 'result') return 'dial-action';
  return 'hangup';
}

/**
 * The fixture of a run. `numbers` maps each real number the run used (digits, no plus) to its 555
 * placeholder; any other run of 7 or more digits is replaced too.
 */
export function sanitise(recorded: Recorded[], numbers: Record<string, string>, date: string): CarrierFixture {
  const clean = (value: string) => {
    let out = value;
    for (const [real, fake] of Object.entries(numbers)) out = out.split(real).join(fake);
    // Ids first, to a marker with no digits, so the number scrub below cannot touch the zero id.
    out = out.replace(UUID, '<id>');
    out = out.replace(/\d{7,}/g, (digits) => (Object.values(numbers).includes(digits) ? digits : '15555550100'));
    return out.split('<id>').join(ZERO_UUID);
  };
  const callbacks = recorded.map((r) => {
    const params: Record<string, string> = {};
    for (const [name, value] of Object.entries(r.params)) {
      if (DROPPED.has(name)) params[name] = '<dropped>';
      else if (/^[\w.+:-]{0,64}$/.test(value)) params[name] = clean(value);
      else params[name] = '<text>';
    }
    return {
      kind: kindOf(r),
      to: r.to,
      path: r.path.replace(/^\/hooks\/[^/]+\//, '/hooks/<route>/'),
      params,
      headers: [...r.headers],
    };
  });
  return { v: 1, carrier: 'plivo', date, callbacks };
}
