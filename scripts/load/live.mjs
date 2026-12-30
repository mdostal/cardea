// Whether the live install has a conversation going on (PANT-4297). It is only read: where its service listens
// (service.json) and its operator token (secrets.env) come from its home, and the question is one request on the
// operator listener of this machine, the event stream of every receptionist, whose first words after the replay are
// "live": the sessions that have not ended, phone calls and meetings alike. No Node process is started and nothing a
// caller said is kept. Anything but a clear answer is "unknown", and the load test treats that as a call.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ASK_MS = 4000;
/** More than any replay of a few live calls; past it the answer is "unknown". */
const MAX_BYTES = 8 * 1024 * 1024;

function whereItRuns(home) {
  const { pid, operator_url: url } = JSON.parse(readFileSync(join(home, 'service.json'), 'utf8'));
  if (!Number.isInteger(pid) || !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(url))
    throw new Error('its service.json is not understood');
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (error.code !== 'EPERM') throw new Error('no service runs on it');
  }
  const token = readFileSync(join(home, 'secrets.env'), 'utf8')
    .match(/^CARDEA_OPERATOR_TOKEN=(.+)$/m)?.[1]
    ?.trim();
  if (!token) throw new Error('its operator token cannot be read');
  return { url, token };
}

/** The sessions named by a whole `live` frame in `text`, or undefined while there is none yet. */
export function sessionsIn(text) {
  const frame = text.match(/(?:^|\n)event: live\ndata: (.*)\n\n/);
  if (!frame) return undefined;
  const { receptionists } = JSON.parse(frame[1]);
  return Object.values(receptionists).reduce((sum, one) => sum + one.sessions.length, 0);
}

/** `{ state: 'quiet' | 'busy' | 'unknown', why? }` for the live install on `home`. */
export async function askLive(home, askMs = ASK_MS) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), askMs);
  try {
    const { url, token } = whereItRuns(home);
    const response = await fetch(`${url}/api/v1/events/stream?receptionists=all`, {
      headers: { authorization: `Bearer ${token}` },
      signal: stop.signal,
      redirect: 'error',
    });
    if (!response.ok) return { state: 'unknown', why: `the live install answered HTTP ${response.status}` };
    const decoder = new TextDecoder();
    let text = '';
    for await (const bytes of response.body) {
      text += decoder.decode(bytes, { stream: true });
      const sessions = sessionsIn(text);
      if (sessions !== undefined) return sessions > 0 ? { state: 'busy' } : { state: 'quiet' };
      if (text.length > MAX_BYTES) break;
    }
    return { state: 'unknown', why: 'the live install did not say whether a call is up' };
  } catch (error) {
    const why = stop.signal.aborted
      ? 'the live install did not answer in time'
      : `the live install cannot be asked: ${error.message}`;
    return { state: 'unknown', why };
  } finally {
    clearTimeout(timer);
    stop.abort();
  }
}
