import type { OutreachCheck } from '../contracts/outreach.js';
import { stayOut } from '../replies/outreach.js';
import { readSettings } from '../settings/service.js';
import type { Store } from '../store/sqlite.js';
import type { HomeRuntime } from './adapters.js';

export function outreachGuard(runtime: HomeRuntime, slug: string, store: Store, channel: string) {
  return (person: string, thread: string) =>
    stayOut(store, channel, thread, person, async () => {
      const choice = (await readSettings(store)).document.adapters.outreach_check;
      if (!choice) return;
      const result = await runtime.resolver.get(slug, 'outreach_check');
      if (!result.ok || result.adapterId !== choice.id) throw new Error('Outreach check unavailable');
      return result.instance as OutreachCheck;
    });
}
