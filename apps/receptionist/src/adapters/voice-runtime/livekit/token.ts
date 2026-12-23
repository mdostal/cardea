// Access tokens for the local talk page (s1-livekit-runtime). The server runs
// in development mode on loopback with a key pair made fresh at each start
// (`devKeys`), so no published default key ever opens it. A token lets one
// browser participant join one receptionist's room, publish its microphone
// and hear the agent; nothing else.
import { randomBytes } from 'node:crypto';
import { AccessToken } from 'livekit-server-sdk';

export interface DevKeys {
  apiKey: string;
  apiSecret: string;
}

/** A fresh key pair for one server run; kept in memory and handed to children in their environment only. */
export function devKeys(): DevKeys {
  return { apiKey: `cardea${randomBytes(6).toString('hex')}`, apiSecret: randomBytes(32).toString('base64url') };
}

/** The `LIVEKIT_KEYS` value the server reads (`key: secret`). */
export function serverKeysEnv(keys: DevKeys): string {
  return `${keys.apiKey}: ${keys.apiSecret}`;
}

/** A room name for one talk session of one receptionist: the slug plus a random part. */
export function talkRoomName(slug: string): string {
  return `talk-${slug}-${randomBytes(4).toString('hex')}`;
}

export interface TalkTokenRequest {
  slug: string;
  room: string;
  identity: string;
  keys: DevKeys;
  /** Seconds the token may be used to join; ten minutes by default. */
  ttlSeconds?: number;
}

/** A join token for one participant in one room of one receptionist. */
export async function mintTalkToken(req: TalkTokenRequest): Promise<string> {
  if (
    !req.room.startsWith(`talk-${req.slug}-`) &&
    !(
      req.identity === 'caller' &&
      (req.room.startsWith(`phone-${req.slug}-`) || req.room.startsWith(`meet-${req.slug}-`))
    )
  )
    throw new Error('the room does not belong to this receptionist');
  const token = new AccessToken(req.keys.apiKey, req.keys.apiSecret, {
    identity: req.identity,
    ttl: req.ttlSeconds ?? 600,
  });
  token.addGrant({
    room: req.room,
    roomJoin: true,
    canPublish: true,
    canSubscribe: true,
    canPublishData: false,
    roomCreate: false,
    roomAdmin: false,
    roomList: false,
  });
  return token.toJwt();
}
