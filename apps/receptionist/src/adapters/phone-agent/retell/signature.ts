// The service's request signature (docs.retellai.com, secure webhook, read 2026-12-27): the header
// `X-Retell-Signature: v=<ms>,d=<hex>`, where `d` is HMAC-SHA256 keyed with the API key over the raw body followed by
// the timestamp `v` in milliseconds. A timestamp more than 5 minutes off is refused. Only this exact format is taken.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const SIGNATURE_HEADER = 'x-retell-signature';
export const MAX_AGE_MS = 5 * 60_000;

const FORMAT = /^v=(\d{1,16}),d=([0-9a-f]{64})$/;

export function sign(rawBody: Buffer | string, apiKey: string, timestampMs: number): string {
  const digest = createHmac('sha256', apiKey)
    .update(Buffer.concat([Buffer.from(rawBody), Buffer.from(String(timestampMs))]))
    .digest('hex');
  return `v=${timestampMs},d=${digest}`;
}

export function verifySignature(
  rawBody: Buffer,
  header: string | string[] | undefined,
  apiKey: string | undefined,
  nowMs: number,
): boolean {
  if (apiKey === undefined || apiKey === '' || typeof header !== 'string') return false;
  const match = FORMAT.exec(header);
  if (match === null) return false;
  const timestamp = Number(match[1]);
  if (!Number.isSafeInteger(timestamp) || Math.abs(nowMs - timestamp) > MAX_AGE_MS) return false;
  const expected = Buffer.from(sign(rawBody, apiKey, timestamp).slice(-64), 'hex');
  const given = Buffer.from(match[2] as string, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}
