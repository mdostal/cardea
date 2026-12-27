// Where an install's local voice runtime listens (PANT-3634), so several installs can share one host,
// each in its own block of loopback ports. Every receptionist with local voice takes three ports from
// each block, in the order the service starts them.
//
// Environment (also in the README service section and `.env.example`):
//   CARDEA_VOICE_PORT_BASE  livekit-server's ports: receptionist i signals on base + 3 × i and carries
//                           media on the next two (TCP, then UDP); default 7880
//   CARDEA_VOICE_LINK_PORT  the rest of each receptionist's voice listeners: receptionist i's worker link
//                           on link + 3 × i, its talk page on the next port and the worker's health server
//                           on the one after; unset by default, when the system picks each port
import { ListenConfigError } from './listen-config.js';

/** Ports one receptionist's voice takes from each block. */
export const VOICE_PORTS_PER_RECEPTIONIST = 3;

export interface VoicePorts {
  /** livekit-server's first signalling port; absent keeps the default. */
  basePort?: number;
  /** The first worker link port; absent lets the system pick every link, talk page and health port. */
  linkPort?: number;
}

/** One receptionist's ports, from the blocks and its place in the start order. */
export interface ReceptionistVoicePorts {
  /** livekit-server's signalling port; TCP and UDP media take the next two. */
  signal: number;
  /** The worker link; absent lets the system pick it, and the talk page and health ports with it. */
  link?: number;
}

type Env = Record<string, string | undefined>;

// A block must hold at least one receptionist's three ports.
const MAX_FIRST_PORT = 65_535 - (VOICE_PORTS_PER_RECEPTIONIST - 1);

function readFirstPort(env: Env, variable: string): number | undefined {
  const raw = env[variable];
  if (raw === undefined || raw === '') return undefined;
  const port = Number(raw);
  if (!/^\d{1,5}$/.test(raw) || port < 1 || port > MAX_FIRST_PORT) {
    throw new ListenConfigError(
      `${variable} must be a whole number from 1 to ${MAX_FIRST_PORT}; got ${JSON.stringify(raw)}.`,
    );
  }
  return port;
}

/**
 * Reads the voice port blocks from the environment. Throws `ListenConfigError`, naming the variable,
 * on an invalid value, and when the two blocks overlap for the first receptionist.
 */
export function resolveVoicePorts(env: Env): VoicePorts {
  const basePort = readFirstPort(env, 'CARDEA_VOICE_PORT_BASE');
  const linkPort = readFirstPort(env, 'CARDEA_VOICE_LINK_PORT');
  if (
    basePort !== undefined &&
    linkPort !== undefined &&
    Math.abs(basePort - linkPort) < VOICE_PORTS_PER_RECEPTIONIST
  ) {
    throw new ListenConfigError(
      `CARDEA_VOICE_PORT_BASE (${basePort}) and CARDEA_VOICE_LINK_PORT (${linkPort}) overlap: each takes ${VOICE_PORTS_PER_RECEPTIONIST} ports per receptionist. Move one of them.`,
    );
  }
  return {
    ...(basePort === undefined ? {} : { basePort }),
    ...(linkPort === undefined ? {} : { linkPort }),
  };
}

/** Receptionist `index`'s ports (0 for the first one started), from the blocks and the default signal port. */
export function receptionistVoicePorts(
  ports: VoicePorts,
  index: number,
  defaultSignal: number,
): ReceptionistVoicePorts {
  const offset = VOICE_PORTS_PER_RECEPTIONIST * index;
  const signal = (ports.basePort ?? defaultSignal) + offset;
  const link = ports.linkPort === undefined ? undefined : ports.linkPort + offset;
  for (const [variable, first] of [
    ['CARDEA_VOICE_PORT_BASE', signal],
    ['CARDEA_VOICE_LINK_PORT', link],
  ] as const) {
    if (first !== undefined && first + VOICE_PORTS_PER_RECEPTIONIST - 1 > 65_535) {
      throw new ListenConfigError(
        `Receptionist ${index + 1}'s voice ports from ${variable} run past 65535; set ${variable} lower.`,
      );
    }
  }
  return link === undefined ? { signal } : { signal, link };
}

/** Every port the first `count` receptionists' voice takes, with the variable each comes from. */
export function voicePortList(
  ports: VoicePorts,
  count: number,
  defaultSignal: number,
): Array<{ port: number; variable: 'CARDEA_VOICE_PORT_BASE' | 'CARDEA_VOICE_LINK_PORT' }> {
  const list: Array<{ port: number; variable: 'CARDEA_VOICE_PORT_BASE' | 'CARDEA_VOICE_LINK_PORT' }> = [];
  for (let i = 0; i < count; i++) {
    const offset = VOICE_PORTS_PER_RECEPTIONIST * i;
    for (let k = 0; k < VOICE_PORTS_PER_RECEPTIONIST; k++) {
      list.push({ port: (ports.basePort ?? defaultSignal) + offset + k, variable: 'CARDEA_VOICE_PORT_BASE' });
      if (ports.linkPort !== undefined)
        list.push({ port: ports.linkPort + offset + k, variable: 'CARDEA_VOICE_LINK_PORT' });
    }
  }
  return list;
}
