// Carrier request authentication for `channel.phone-twilio` (s1-phone-twilio). Every webhook and the
// relay WebSocket handshake carry `X-Twilio-Signature`: an HMAC, keyed with the account's auth token,
// over the exact URL the carrier requested followed by the form parameters sorted by name. The check
// is the SDK's (`validateRequest`, `validateRequestWithBody`), which compares in constant time.
//
// Checked on 2026-12-12 against https://www.twilio.com/docs/usage/webhooks/webhooks-security and
// https://www.twilio.com/docs/voice/conversationrelay/onboarding, and against twilio 6.4.0's
// lib/webhooks/webhooks.js:
//   form posts            validateRequest(token, header, url, params)
//   raw (JSON) bodies     validateRequestWithBody(token, header, url, body); the URL carries bodySHA256
//   relay handshake       the same header on the upgrade request, over the `wss://` URL given in the
//                         TwiML with no parameters. The carrier's pages say "the same mechanism as
//                         webhooks" and do not spell out the URL form; `wss://` is what a public
//                         write-up found, so the `https://` form of the same address is accepted too.
//
// Everything fails closed: a missing header, a missing token, a repeated header, an unknown
// algorithm or any thrown error is a refusal. Nothing here logs, and no refusal says why.
import twilio from 'twilio';

export const SIGNATURE_HEADER = 'x-twilio-signature';
export const SIGNATURE_SETTINGS_HEADER = 'x-twilio-webhooks-signature-settings';

const ALGORITHMS: ReadonlySet<string> = new Set(['HMAC_SHA1', 'HMAC_SHA256']);

/** Form parameters as the carrier posted them; a repeated name holds every value. */
export type FormParams = Record<string, string | string[]>;

export interface VerifyTwilioRequest {
  /** The full public URL the carrier requested, query string included, exactly as it was given to the carrier. */
  url: string;
  /** The form parameters of a form post. Use `{}` for a request with no body (the relay handshake). */
  params?: FormParams;
  /** The raw body of a JSON request; the URL then carries `bodySHA256`. */
  rawBody?: string;
  /** The `X-Twilio-Signature` header as received. */
  signatureHeader: string | string[] | undefined;
  /** The `X-Twilio-Webhooks-Signature-Settings` header, when the carrier sent one. */
  settingsHeader?: string | string[] | undefined;
  authToken: string | undefined;
}

/** True only when the signature was made over this request with this token. Never throws. */
export function verifyTwilioRequest(input: VerifyTwilioRequest): boolean {
  const { url, authToken, signatureHeader, settingsHeader } = input;
  if (typeof authToken !== 'string' || authToken.length === 0) return false;
  if (typeof signatureHeader !== 'string' || signatureHeader.length === 0) return false;
  if (typeof url !== 'string' || url.length === 0) return false;
  if (settingsHeader !== undefined && typeof settingsHeader !== 'string') return false;
  if ((input.params === undefined) === (input.rawBody === undefined)) return false;
  try {
    const algorithm = twilio.getSignatureAlgorithm(settingsHeader);
    if (!ALGORITHMS.has(algorithm.toUpperCase())) return false;
    if (input.rawBody !== undefined) {
      return twilio.validateRequestWithBody(authToken, signatureHeader, url, input.rawBody, algorithm) === true;
    }
    return twilio.validateRequest(authToken, signatureHeader, url, input.params ?? {}, algorithm) === true;
  } catch {
    return false;
  }
}

/** Parses an `application/x-www-form-urlencoded` body. A repeated name keeps every value, in order. */
export function parseFormBody(body: Buffer | string): FormParams {
  const params: FormParams = Object.create(null) as FormParams;
  const text = typeof body === 'string' ? body : body.toString('utf8');
  for (const [name, value] of new URLSearchParams(text)) {
    const held = params[name];
    if (held === undefined) params[name] = value;
    else if (Array.isArray(held)) held.push(value);
    else params[name] = [held, value];
  }
  return params;
}

/** The first value of a form parameter, or `undefined`. */
export function formValue(params: FormParams, name: string): string | undefined {
  const value = Object.hasOwn(params, name) ? params[name] : undefined;
  return Array.isArray(value) ? value[0] : value;
}
