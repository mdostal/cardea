// D111. Evidence can only stand cover down. Never expose a party identity or a control capability.
export type Presence = {
  state: 'present' | 'missing' | 'unclear';
  reason: 'tile' | 'operator' | 'yes' | 'timeout' | 'near' | 'unknown' | 'waiting' | 'no' | 'absent';
  name?: string;
};

const words = (name: string) => name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim().split(/\s+/u);
const key = (name: string) => words(name).join('');

function near(tile: string, name: string) {
  const parts = words(name);
  const initials = parts.map((part) => Array.from(part)[0]).join('');
  const short = key(tile).replaceAll('.', '');
  return (
    !!short &&
    (short === initials ||
      short.startsWith(key(name)) ||
      words(tile).some((part) => parts.includes(part)) ||
      parts.some((part) => short === part[0]))
  );
}

export function operatorPresence(deps: {
  names: readonly string[];
  spoken: string;
  deadline: number;
  now(): number;
  publish(value: Presence): void;
  notice(): void;
}) {
  let current: Presence | undefined;
  let until: number | undefined;
  let denied = false;
  let uncertain: Presence | undefined;
  function set(value: Presence) {
    if (current?.state === value.state && current.reason === value.reason && current.name === value.name) return;
    current = value;
    deps.publish(value);
  }
  function present(reason: Presence['reason'], name?: string) {
    until = undefined;
    set({ state: 'present', reason, ...(name ? { name } : {}) });
    if (reason === 'timeout' || reason === 'yes') deps.notice();
  }
  function tick() {
    if (current?.state === 'present') return;
    if (until !== undefined && deps.now() >= until) return present('timeout');
    if (until !== undefined) return;
    if (!denied && uncertain) return set(uncertain);
    if (deps.now() >= deps.deadline) set({ state: 'missing', reason: denied ? 'no' : 'absent' });
    else set({ state: 'unclear', reason: denied ? 'no' : 'waiting' });
  }
  return {
    current: () => current,
    here() {
      present('operator');
    },
    // A full snapshot handles joins, departures and renames even when the count stays the same.
    roster(tiles: readonly string[] | undefined, complete = tiles !== undefined) {
      if (current?.state === 'present') return;
      const match = tiles?.find((tile) => deps.names.some((name) => key(tile) === key(name)));
      if (match) return present('tile', match);
      const candidate = tiles?.find((tile) => deps.names.some((name) => near(tile, name)));
      uncertain = candidate
        ? { state: 'unclear', reason: 'near', name: candidate }
        : !complete || !deps.names.length
          ? { state: 'unclear', reason: 'unknown' }
          : undefined;
      tick();
    },
    tick,
    question() {
      tick();
      if (!uncertain || current?.state === 'present' || denied || until !== undefined) return;
      until = deps.now() + 20_000;
      return `Has ${deps.spoken} joined yet?`;
    },
    answer(text: string) {
      if (until === undefined) return;
      if (deps.now() >= until) return tick();
      const answer = text
        .trim()
        .toLowerCase()
        .replace(/[.,!?]/g, '')
        .replace(/\s+/g, ' ');
      if (/^(yes|yeah|yep|yes they have)$/.test(answer)) present('yes');
      else if (/^(no|nope|not yet|no not yet)$/.test(answer)) {
        until = undefined;
        denied = true;
        tick();
      }
    },
  };
}
export type OperatorPresence = ReturnType<typeof operatorPresence>;
