// What a receptionist is connected to and whether it answers people, from `settings.show` (PANT-3424): Home's next
// steps and the Calendar read it. A session that cannot read the settings gets null, and nothing is claimed.
import { useEffect, useState } from 'react';
import { useServices } from './services';

/** The setting that lets it answer people outside; answering also needs the answer rules and the level. */
export const ANSWERING = 'response_rules.may_respond';

/**
 * Whether it answers people outside: every switch it needs, as `settings.show` says (PANT-3553), or, from a server
 * that does not say, `may_respond` alone.
 */
export function answersPeople(view: {
  answering?: boolean;
  settings: readonly { setting: string; value: unknown }[];
}): boolean {
  if (view.answering !== undefined) return view.answering;
  return view.settings.some((row) => row.setting === ANSWERING && String(row.value) === 'true');
}

export interface Connections {
  has(capability: string): boolean;
  /** Whether it answers people outside; until then only the operator can talk to it. */
  answering: boolean;
}

export function useConnections(slug: string): Connections | null {
  const { client } = useServices();
  const [connections, setConnections] = useState<Connections | null>(null);
  useEffect(() => {
    let live = true;
    setConnections(null);
    client.call('settings.show', { slug }).then(
      (result) => {
        if (!live || result.kind !== 'done') return;
        const chosen = new Set(result.data.adapters.filter((row) => row.adapter !== null).map((row) => row.capability));
        setConnections({
          has: (capability) => chosen.has(capability),
          answering: answersPeople(result.data),
        });
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [client, slug]);
  return connections;
}
