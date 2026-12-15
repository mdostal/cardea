// What a CLI command shows of the running service (PANT-2522). The text channels run inside `cardea
// start`; the command is another process, whose own view of them is empty. So `channels list`, `status`
// and `doctor` ask the service of this home for the state of each channel and put it over what they read
// from the settings. With no service running they say `not_started`, as they know it.
import type { DoctorFinding } from '@cardea/conversation';
import { askService } from '../home/ask-service.js';
import type { HomePath } from '../home/resolve.js';
import type { ChannelRow, OperationServices, ReceptionistStatus } from '../operations/types.js';
import { bookingOf } from '../settings/schema.js';
import { receptionistSettings } from '../settings/service.js';
import type { Slug } from '../store/slug.js';
import { isInitialised } from './init.js';
import { receptionistStatus } from './status.js';

/** How long a command waits for the service before it shows what it knows by itself. */
const ANSWER_MS = 5_000;
const NO_ANSWER = 'the running service did not answer';

type ChannelStates = NonNullable<ReceptionistStatus['channels']>;

// A configured channel can be down, serving guests, or missing its notice destination.
// Only the running service can report that an operator channel actually has notify.
export async function bookingNoticeFindings(
  home: HomePath,
  rows: readonly { slug: string; channels?: ChannelStates }[],
): Promise<DoctorFinding[]> {
  if (!isInitialised(home)) return [];
  const findings: DoctorFinding[] = [];
  for (const { slug, state } of await receptionistStatus(home)) {
    if (
      state !== 'ready' ||
      rows.find((row) => row.slug === slug)?.channels?.some((c) => c.state === 'running' && c.notify)
    )
      continue;
    const stored = await receptionistSettings(home, slug as Slug);
    if (!stored.ok) continue;
    const booking = bookingOf(stored.settings.document);
    if (booking.mode === 'off' || !booking.event_type) continue;
    findings.push({
      level: 'warn',
      message: `${slug}: held bookings will wait unseen because no operator channel is running with notices.`,
      fix: `Check cardea booking list ${slug} and connect an operator_only channel with a notice destination.`,
    });
  }
  return findings;
}

/** What `doctor` says of each connected channel of the running service. */
export function channelFindings(
  rows: readonly { readonly slug: string; readonly channels?: ChannelStates }[],
): DoctorFinding[] {
  return rows.flatMap(({ slug, channels = [] }) =>
    channels.flatMap(({ adapter, state, reason }): DoctorFinding[] => {
      const name = `${slug} ${adapter}`;
      const disconnect = `cardea channels disconnect ${slug} ${adapter}`;
      if (state === 'running') return [{ level: 'ok', message: `${name}: running.` }];
      if (state === 'connecting') {
        return [
          {
            level: 'warn',
            message: `${name}: not connected, still trying${reason === undefined ? '.' : `: ${reason}`}`,
            fix: `If its token is wrong or was revoked, run ${disconnect}, then connect it again.`,
          },
        ];
      }
      if (state === 'failed') {
        return [
          {
            level: 'fail',
            message: `${name}: did not start: ${reason ?? 'unknown reason'}`,
            fix: `Fix the cause named above, or run ${disconnect}.`,
          },
        ];
      }
      return [];
    }),
  );
}

/** One read of the running service: its answer, undefined when none runs, or that it did not answer. */
async function read<T>(
  home: HomePath,
  operation: string,
  body: Record<string, unknown>,
): Promise<T | undefined | typeof NO_ANSWER> {
  try {
    const answer = await askService(home, operation, body, ANSWER_MS);
    if (answer === undefined) return undefined;
    return answer.ok ? (answer.data as T) : NO_ANSWER;
  } catch {
    return NO_ANSWER;
  }
}

/** The services of a CLI process, which also see the channels of the service that runs on the same home. */
export function withRunningService(services: OperationServices): OperationServices {
  const statusOf = (home: HomePath) => read<{ receptionists: ReceptionistStatus[] }>(home, 'status.get', {});

  const { channels } = services;

  return {
    ...services,
    ...(channels === undefined
      ? {}
      : {
          channels: {
            ...channels,
            async list(home, slug) {
              const stored = await channels.list(home, slug);
              if (!stored.ok || stored.channels.length === 0) return stored;
              const now = await read<{ channels: (ChannelRow & { reason: string | null })[] }>(home, 'channels.list', {
                slug,
              });
              if (now === undefined) return stored;
              if (now === NO_ANSWER) {
                return { ...stored, channels: stored.channels.map((row) => ({ ...row, reason: NO_ANSWER })) };
              }
              const live = new Map(now.channels.map((row) => [row.adapter, row]));
              return {
                ...stored,
                channels: stored.channels.map((row) => {
                  const seen = live.get(row.adapter);
                  if (seen === undefined) return row;
                  const { state, reason, sessions_today } = seen;
                  return { ...row, state, sessions_today, ...(reason === null ? {} : { reason }) };
                }),
              };
            },
          },
        }),
    async receptionistStatus(home) {
      const rows = await services.receptionistStatus(home);
      const now = await statusOf(home);
      if (now === undefined || now === NO_ANSWER) return rows;
      const live = new Map(now.receptionists.map((row) => [row.slug, row.channels]));
      return rows.map((row) => {
        const channels = live.get(row.slug);
        return channels === undefined ? row : { ...row, channels };
      });
    },
    async doctor(home) {
      const findings = await services.doctor(home);
      const now = await statusOf(home);
      if (now === undefined) return [...findings, ...(await bookingNoticeFindings(home, []))];
      if (now === NO_ANSWER) {
        return [...findings, { level: 'warn', message: `${NO_ANSWER}; the state of its text channels is not known.` }];
      }
      return [
        ...findings,
        ...channelFindings(now.receptionists),
        ...(await bookingNoticeFindings(home, now.receptionists)),
      ];
    },
  };
}
