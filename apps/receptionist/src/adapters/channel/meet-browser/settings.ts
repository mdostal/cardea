// What `channel.meet-browser` is pinned to and where it may be (j3-browser-join, D33).
//
// The bot is joinly (MIT), a separate service the operator starts with one printed command. It hears
// meetings and asks nobody who they are, so it is bound to, and only ever looked for on, this machine.
import { isIP } from 'node:net';
import { z } from 'zod';

export const MEET_BROWSER_ID = 'channel.meet-browser';

/** The release this adapter was written against. */
export const MEETING_BOT_VERSION = '0.5.4';
/** That release by digest (amd64 and arm64): a tag can move, this cannot. */
export const MEETING_BOT_IMAGE =
  'ghcr.io/joinly-ai/joinly@sha256:d19ca294eb24625d69d8069d0168cb5214af3652fbf721eb07480177eb4b9ea0';

export const DEFAULT_BOT_URL = 'http://127.0.0.1:8765';
/** The port the service has inside its container. */
const BOT_PORT = 8000;

/** Thrown for an address that is not this machine's. It names the rule, never the address. */
export class NotLoopbackError extends Error {
  constructor() {
    super(`${MEET_BROWSER_ID}: the meeting bot must be at a loopback address of this machine (127.0.0.1)`);
    this.name = 'NotLoopbackError';
  }
}

/** True for `http://` on 127.0.0.0/8, ::1 or localhost. */
export function isLoopbackUrl(url: URL): boolean {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const here = host === 'localhost' || host === '::1' || (isIP(host) === 4 && host.startsWith('127.'));
  return url.protocol === 'http:' && here && url.username === '' && url.password === '';
}

function isBotAddress(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return isLoopbackUrl(url) && url.pathname === '/' && url.search === '' && url.hash === '';
}

export const MeetBrowserSettingsSchema = z.strictObject({
  /** Where the bot listens. The name says the rule, because a refusal names the setting only. */
  loopback_url: z
    .string()
    .max(100)
    .refine(isBotAddress, 'must be an http loopback address of this machine, such as http://127.0.0.1:8765')
    .default(DEFAULT_BOT_URL),
});
export type MeetBrowserSettings = z.infer<typeof MeetBrowserSettingsSchema>;

/** The one command that starts the bot for `botUrl`, bound to this machine only. */
export function startCommand(botUrl: string): string {
  const { hostname, port } = new URL(botUrl);
  const host = hostname === 'localhost' ? '127.0.0.1' : hostname;
  return `docker run --rm -d --name cardea-meeting-bot -p ${host}:${port || '80'}:${BOT_PORT} ${MEETING_BOT_IMAGE}`;
}

/** What the operator reads before the joiner is added. */
export function setupText(botUrl: string): string {
  return [
    'This way in opens the meeting link in a browser that runs on this machine, in a separate program: joinly, open source (MIT).',
    'It needs a container runtime such as Docker or Podman, about 2.5 GB of disk and a machine that can run a browser with sound. It joins one meeting at a time.',
    'Cardea does not start, stop or download it. Start it yourself with this command, in another terminal:',
    '',
    `  ${startCommand(botUrl)}`,
    '',
    'It joins as a guest with a name that says it is an AI assistant, and signs in to no account of yours.',
    'Some meeting services do not allow automated participants, and they change their pages: check their terms, and prefer dial-in where a meeting has a number.',
    'The bot has no password. While it runs, any program on this machine can use it, so do not open its port to other machines.',
  ].join('\n');
}
