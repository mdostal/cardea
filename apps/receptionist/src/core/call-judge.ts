// The model that scores a receptionist's finished calls (PANT-3286): `judge.model`. A plain name is another
// model of the receptionist's own llm adapter, with the same key and endpoint; `llm.<adapter>/<model>` is a
// model of another llm adapter of this build, with that adapter's own stored key. No default is guessed:
// scoring sends the call to a model and costs money, so a person chooses it.
import type { LlmAdapter } from '@cardea/conversation';
import { namedModel } from '../adapters/llm/deep.js';
import { CallJudgeError, type DroppedMark } from '../calls/judge.js';
import type { Logger } from '../log/logger.js';
import { judgeModelOf } from '../settings/schema.js';
import { readSettings } from '../settings/service.js';
import { readReceptionistFile } from '../store/receptionist-store.js';
import type { HomePath, Slug } from '../store/slug.js';
import type { AdapterMechanism } from './main.js';
import { openNamedModel } from './named-model.js';

export interface CallJudge {
  llm: LlmAdapter;
  /** `llm.<adapter>/<model>`. */
  modelId: string;
  /** Logs a mark that was thrown away: ids and why, never text of the call. */
  dropped(callId: string, mark: DroppedMark): void;
  close(): Promise<void>;
}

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
    const choice = await runtime.choose(slug, 'llm');
    const named = namedModel(chosen, choice?.adapterId ?? '');
    const llm = await openNamedModel(
      { runtime, registry: mechanism.registry },
      slug,
      named,
      async () => {
        const resolved = await runtime.resolver.get(slug, 'llm');
        return resolved.ok ? (resolved.instance as LlmAdapter) : undefined;
      },
      choice?.adapterId,
    );
    if (llm === undefined) {
      throw new CallJudgeError(
        `The model that scores the calls of ${slug} (judge.model) cannot be opened. Check it and the receptionist's model with cardea settings show ${slug} and cardea doctor.`,
      );
    }
    return {
      llm,
      modelId: `${named.adapter}/${named.model}`,
      dropped: (callId, mark) =>
        logger?.warn({ receptionist: slug, callId, ...mark }, 'a mark of the call judge had no quote from the call'),
      close: () => runtime.close(),
    };
  } catch (error) {
    await runtime.close();
    throw error;
  }
}
