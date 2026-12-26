// The name of the assistant a receptionist goes by (PANT-3518), so the talk page can say "Call Emily". The name is
// operator text from the envelope's `untrusted` part; it is only ever drawn as text.
import { useEffect, useState } from 'react';
import { untrustedAt } from '../api/operations';
import { useServices } from '../app/services';

export function useAssistantName(slug: string | null): string | undefined {
  const { client } = useServices();
  const [name, setName] = useState<string | undefined>(undefined);
  useEffect(() => {
    let live = true;
    setName(undefined);
    if (!slug) return;
    client.call('assistants.list', {}).then(
      (result) => {
        if (!live || result.kind !== 'done') return;
        const list = result.data.assistants;
        // The one it wears by default, else any one it wears.
        const wornBy = list.findIndex((one) => one.roles.some((r) => r.role === slug && r.default));
        const found = wornBy >= 0 ? wornBy : list.findIndex((one) => one.roles.some((r) => r.role === slug));
        if (found < 0) return;
        const text = untrustedAt(result.untrusted, `assistants[${found}].name`)?.text ?? list[found]?.name;
        if (text?.trim()) setName(text.trim());
      },
      () => {
        // Not readable here: the page says "Talk by voice" instead of a name.
      },
    );
    return () => {
      live = false;
    };
  }, [client, slug]);
  return name;
}
