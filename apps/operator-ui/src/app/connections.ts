// What a receptionist is connected to and whether it answers people, from `settings.show` (PANT-3424): Home's next
// steps, what it does for you (PANT-3534) and the Calendar read it. A session that cannot read the settings gets
// null, and nothing is claimed.
import { useEffect, useState } from 'react';
import { useServices } from './services';

/** The setting that switches answering people outside on. */
export const ANSWERING = 'response_rules.may_respond';

export interface Connections {
  has(capability: string): boolean;
  /** Whether it answers people outside; until then only the operator can talk to it. */
  answering: boolean;
  /** A setting's value as text; undefined when the settings do not list it. */
  setting(name: string): string | undefined;
  /** The chosen adapter of a connection in plain words; undefined when none is chosen or it has no words. */
  adapterLabel(capability: string): string | undefined;
  /** How many knowledge entries it has; null when the settings do not say. */
  facts: number | null;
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
        const values = new Map(result.data.settings.map((row) => [row.setting, String(row.value)]));
        const labels = new Map(
          result.data.adapters.flatMap((row) =>
            row.adapter !== null && row.adapter_label ? [[row.capability, row.adapter_label] as const] : [],
          ),
        );
        setConnections({
          has: (capability) => chosen.has(capability),
          answering: values.get(ANSWERING) === 'true',
          setting: (name) => values.get(name),
          adapterLabel: (capability) => labels.get(capability),
          facts: result.data.knowledge_entries?.length ?? null,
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
