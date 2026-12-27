// Keeps a published phone agent in step with its receptionist (s28-phone-agent): the running service asks each
// ready receptionist, when it starts and then once a minute, whether the instructions it would publish now
// differ from the ones published, and republishes only then. It never publishes a first time; that is an
// approval-required operation (D41).
export const PHONE_AGENT_REFRESH_MS = 60_000;

export interface PhoneAgentRefreshDeps {
  /** The ready receptionists, read each round. */
  receptionists(): readonly string[] | Promise<readonly string[]>;
  /** Republishes one receptionist's agent when its instructions changed; undefined when nothing is published. */
  refresh(slug: string): Promise<{ ok: true } | { ok: false; reason: string } | undefined>;
  warn(message: string): void;
  everyMs?: number;
}

export interface PhoneAgentRefresh {
  /** One round now; resolves when it is done. */
  round(): Promise<void>;
  stop(): Promise<void>;
}

export function startPhoneAgentRefresh(deps: PhoneAgentRefreshDeps): PhoneAgentRefresh {
  let running: Promise<void> | undefined;
  let stopped = false;
  const round = (): Promise<void> => {
    running ??= (async () => {
      try {
        for (const slug of await deps.receptionists()) {
          if (stopped) return;
          try {
            const outcome = await deps.refresh(slug);
            if (outcome !== undefined && !outcome.ok) {
              deps.warn(`phone agent of ${slug} was not brought up to date: ${outcome.reason}`);
            }
          } catch {
            deps.warn(`phone agent of ${slug} was not brought up to date`);
          }
        }
      } catch {
        deps.warn('phone agents were not brought up to date: the receptionists could not be read');
      }
    })().finally(() => {
      running = undefined;
    });
    return running;
  };
  const first = setTimeout(() => void round(), 0);
  const timer = setInterval(() => void round(), deps.everyMs ?? PHONE_AGENT_REFRESH_MS);
  first.unref?.();
  timer.unref?.();
  return {
    round,
    async stop() {
      stopped = true;
      clearTimeout(first);
      clearInterval(timer);
      await running;
    },
  };
}
