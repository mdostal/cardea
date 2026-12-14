// Slack webhook signature verification over raw request bytes (c4-slack-adapter, C4.36).
// Uses HMAC-SHA256 over `v0:<timestamp>:<rawBody>` with a 5-minute replay window and
// constant-time comparison.
import { createHmac, timingSafeEqual } from 'node:crypto';

export interface VerifySlackSignatureInput {
  signingSecret: string;
  timestamp: string;
  signature: string;
  rawBody: Buffer;
  nowSeconds: number;
  maxAgeSeconds?: number;
}

/** Computes a Slack `v0=...` signature over raw bytes. */
export function signSlackPayload(signingSecret: string, timestamp: string, rawBody: Buffer): string {
  const digest = createHmac('sha256', signingSecret)
    .update(`v0:${timestamp}:`, 'utf8')
    .update(rawBody)
    .digest('hex');
  return `v0=${digest}`;
}

/** Verifies a Slack webhook signature over raw bytes within the timestamp window. */
export function verifySlackSignature(input: VerifySlackSignatureInput): boolean {
  const maxAge = input.maxAgeSeconds ?? 300;
  if (!/^\d+$/.test(input.timestamp)) return false;
  const ts = Number.parseInt(input.timestamp, 10);
  if (!Number.isSafeInteger(ts)) return false;
  if (Math.abs(input.nowSeconds - ts) > maxAge) return false;

  const expected = signSlackPayload(input.signingSecret, input.timestamp, input.rawBody);
  const actualBuf = Buffer.from(input.signature, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (actualBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(actualBuf, expectedBuf);
}
