import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PublicRequest } from '../../../contracts/public-routes.js';

// Plivo V3 POST canonicalization, with no query allowed on any of our callbacks.
export function verifiedForm(req: PublicRequest, base: string, token: string | undefined) {
  if (!req.rawBody || req.query) return;
  const form = new URLSearchParams(req.rawBody.toString());
  if (!form.size || new Set(form.keys()).size !== form.size) return;
  form.sort();
  const pairs = Array.from(form, ([k, v]) => k + v).join('');
  if (validSignature(req, `${base}${req.path}?${pairs}`, token)) return form;
}

export function validSignature(req: PublicRequest, url: string, token: string | undefined) {
  const nonce = req.headers['x-plivo-signature-v3-nonce'];
  const signature = req.headers['x-plivo-signature-v3'];
  if (!token || req.query || typeof nonce !== 'string' || !nonce || typeof signature !== 'string') return false;
  const expected = createHmac('sha256', token).update(`${url}.${nonce}`).digest();
  return signature.split(',').some((value) => {
    const actual = Buffer.from(value, 'base64');
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  });
}
export const xml = (body: string) => ({
  status: 200,
  headers: { 'content-type': 'application/xml' },
  body: `<Response>${body}</Response>`,
});
export const escapeXml = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
