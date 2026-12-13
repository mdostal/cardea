// `cardea dev-phone` (s1-phone-twilio): runs the development phone launcher until it is stopped. Like
// `talk` it owns the terminal and is not a request/response operation, so it is listed in
// operations/exclusions.ts and has no API or MCP form. No flag takes a secret: the carrier's auth
// token and the model key come from the environment (see src/phone/dev-launcher.ts).
import {
  type DevPhone,
  type DevPhoneIo,
  devPhoneBanner,
  parsePublicUrl,
  startDevPhone,
} from '../../phone/dev-launcher.js';
import { talkModelFromEnv } from './talk.js';

export interface DevPhoneRunOptions {
  config?: string;
  publicUrl?: string;
}

export interface DevPhoneRunIo {
  env: NodeJS.ProcessEnv;
  write(line: string): void;
  /** Stops the launcher when aborted; default: SIGINT or SIGTERM. */
  signal?: AbortSignal;
  /** Test seams, passed to the launcher. */
  model?: DevPhoneIo['model'];
  listen?: DevPhoneIo['listen'];
  /** Called once the launcher listens. */
  onStarted?(phone: DevPhone): void;
}

function untilStopped(signal: AbortSignal | undefined): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal !== undefined) {
      if (signal.aborted) resolve();
      else signal.addEventListener('abort', () => resolve(), { once: true });
      return;
    }
    process.once('SIGINT', () => resolve());
    process.once('SIGTERM', () => resolve());
  });
}

/** Starts the launcher, prints where to point the carrier, and resolves when it has been stopped. */
export async function runDevPhone(opts: DevPhoneRunOptions, io: DevPhoneRunIo): Promise<void> {
  const publicUrl = parsePublicUrl(opts.publicUrl);
  const phone = await startDevPhone(
    { ...(opts.config === undefined ? {} : { config: opts.config }), publicUrl },
    {
      env: io.env,
      write: io.write,
      model: io.model ?? (() => talkModelFromEnv(io.env)),
      ...(io.listen ? { listen: io.listen } : {}),
    },
  );
  try {
    for (const line of devPhoneBanner(phone, publicUrl)) io.write(line);
    io.onStarted?.(phone);
    await untilStopped(io.signal);
  } finally {
    await phone.close();
  }
}
