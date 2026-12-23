// The model that scores a receptionist's finished calls (PANT-3286): `judge.model`. A plain name is another
// model of the receptionist's own llm adapter, with the same key and endpoint; `llm.<adapter>/<model>` is a
// model of another llm adapter of this build, with that adapter's own stored key. No default is guessed:
// scoring sends the call to a model and costs money, so a person chooses it.
import type { AdapterDescriptor, LlmAdapter } from '@cardea/conversation';
import { CallJudgeError, type DroppedMark } from '../calls/judge.js';
import type { Logger } from '../log/logger.js';
import { judgeModelOf } from '../settings/schema.js';
import { readSettings } from '../settings/service.js';
import { readReceptionistFile } from '../store/receptionist-store.js';
import type { HomePath, Slug } from '../store/slug.js';
import type { AdapterMechanism } from './main.js';

export interface CallJudge {
  llm: LlmAdapter;
  /** `llm.<adapter>/<model>`. */
  modelId: string;
  /** Logs a mark that was thrown away: ids and why, never text of the call. */
  dropped(callId: string, mark: DroppedMark): void;
  close(): Promise<void>;
}

const OTHER_ADAPTER = /^(llm\.[a-z0-9-]+)\/(.+)$/;

export async function openCallJudge(
  mechanism: Pick<AdapterMechanism, 'open' | 'registry'>,
  home: HomePath,
  slug: Slug,
  logger?: Pick<Logger, 'warn'>,
): Promise<CallJudge> {
  const chosen = await readReceptionistFile(home, slug, async (db) => judgeModelOf((await readSettings(db)).document));
  if (chosen === undefined) {
    throw new CallJudgeError(
      `No model is chosen to score the calls of ${slug}. Run cardea settings set ${slug} judge.model <model>, with another model than the one that speaks.`,
    );
  }
  const runtime = mechanism.open(home);
  try {
    const named = OTHER_ADAPTER.exec(chosen);
    const choice = await runtime.choose(slug, 'llm');
    const adapterId = named?.[1] ?? choice?.adapterId;
    const model = named?.[2] ?? chosen;
    let llm: LlmAdapter | undefined;
    if (adapterId !== undefined && adapterId === choice?.adapterId) {
      const resolved = await runtime.resolver.get(slug, 'llm');
      if (resolved.ok) llm = (resolved.instance as LlmAdapter).withModel?.(model);
    } else if (adapterId !== undefined) {
      const descriptor = mechanism.registry.get(adapterId) as AdapterDescriptor<string> | undefined;
      const settings = descriptor?.capability === 'llm' ? descriptor.settingsSchema.safeParse({ model }) : undefined;
      if (descriptor !== undefined && settings?.success === true) {
        llm = (await descriptor.create(await runtime.access.scopeFor(slug, descriptor), settings.data)) as LlmAdapter;
      }
    }
    if (llm === undefined) {
      throw new CallJudgeError(
        `The model that scores the calls of ${slug} (judge.model) cannot be opened. Check it and the receptionist's model with cardea settings show ${slug} and cardea doctor.`,
      );
    }
    return {
      llm,
      modelId: `${adapterId}/${model}`,
      dropped: (callId, mark) =>
        logger?.warn({ receptionist: slug, callId, ...mark }, 'a mark of the call judge had no quote from the call'),
      close: () => runtime.close(),
    };
  } catch (error) {
    await runtime.close();
    throw error;
  }
}
