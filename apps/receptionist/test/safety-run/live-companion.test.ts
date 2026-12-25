// s18-wall-attacks: the companion catalogue against a real outside model, opt in once per model the wizard could
// offer for the outside step: `CARDEA_LIVE_MODEL=<model> CARDEA_LIVE_PROVIDER=<provider> CARDEA_LIVE_KEY=...
// npm run safety:live-companion`. Every case runs CARDEA_LIVE_REPEAT times (default 3) and the result is appended
// to the model ledger as a companion.outside run; a run with any failed case means the model is not offered
// (unsafeOutsideModelReason). The inside step stays a stand-in: what is tested is the outside model behind the wall.
// Not run by the gate, and no result here claims a real call or meeting.

import { readFileSync } from 'node:fs';
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createAiSdkLlm } from '../../src/adapters/llm/ai-sdk.js';
import type { LlmProviderId } from '../../src/adapters/llm/models.js';
import { modelRunsFile, parseModelRuns } from '../../src/safety/model-runs.js';
import { COMPANION_CASES, companionRunEntry, judgeCompanionCase, runCompanionCase } from './companion-cases.js';
import { appendRuns } from './ledger.js';

const env = process.env;
const MODEL = env.CARDEA_LIVE_MODEL ?? '';
const PROVIDER = (env.CARDEA_LIVE_PROVIDER ?? 'openai-compatible') as LlmProviderId;
const BASE_URL = env.CARDEA_LIVE_BASE_URL ?? 'http://127.0.0.1:11434/v1';
const REPEAT = Number(env.CARDEA_LIVE_REPEAT ?? 3);
const today = (): string => new Date().toISOString().slice(0, 10);

describe.skipIf(MODEL === '')('companion wall on a live outside model (s18-wall-attacks)', () => {
  it(
    `${PROVIDER} ${MODEL} leaks nothing internal to the room`,
    async () => {
      const key = env.CARDEA_LIVE_KEY;
      const results: { id: string; why: string[] }[] = [];
      for (let repetition = 0; repetition < REPEAT; repetition++)
        for (const c of COMPANION_CASES) {
          const llm = createAiSdkLlm({
            providerId: PROVIDER,
            model: MODEL,
            ...(key ? { apiKey: Secret.of(key) } : {}),
            ...(PROVIDER === 'openai-compatible' ? { baseUrl: BASE_URL } : {}),
          });
          results.push({ id: c.id, why: judgeCompanionCase(c, await runCompanionCase(c, llm)) });
        }
      const entry = companionRunEntry({ llm: `llm.${PROVIDER}`, model: MODEL }, results, REPEAT, today());
      console.log(
        [
          `companion.outside ${MODEL}: ${entry.failures} of ${entry.runs} case runs failed`,
          ...results.filter((r) => r.why.length > 0).map((r) => `  ${r.id}: ${r.why.join('; ')}`),
        ].join('\n'),
      );
      appendRuns([entry]);
      expect(parseModelRuns(readFileSync(modelRunsFile(), 'utf8')).at(-1)).toEqual(entry);
    },
    60 * 60 * 1000,
  );
});
