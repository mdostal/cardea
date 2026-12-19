# Model study

The receptionist model study lives in the repository (PANT-2911). It tests language models, transcribers, voices and realtime speech models on the same short screening calls, writes the numbers to this folder, and the setup wizard's model step reads them. Rerun it when a provider adds a model and the wizard's suggestions follow.

The study that ships was **imported from the 16 December 2026 run** of the earlier scratch harness: model names, scores, cost per call and wait only (`meta.json` says so in its `imported` field). The first run with `npm run model-study` replaces it. Nothing personal is in any file here: the callers in the bench are invented.

## What is in this folder

```
docs/research/model-study/
  README.md          this file
  <date>/            one folder per run: llm.json, speech.json, realtime.json, meta.json, report.html
  latest/            a copy of the newest run (what the wizard reads)
```

- `llm.json`: for each language model, how many of the 45 questions asked in the words of the call it answered right (`own`), how many asked in other words (`other`), the claim checks, failed replies, the median and slowest-tenth wait for an answer, and the cost of a reply and of a three-minute call.
- `speech.json`: transcribers (facts kept, word error rate, wait, price a minute) and voices (lines read back the same, wait, price per 1,000 characters).
- `realtime.json`: realtime models (first sound, rules kept on the turns checked, price a minute and per call).
- `meta.json`: the date, what the run **spent**, the cap it ran under, one line for each run (`done`, `failed`, `skipped-cap`), the two fixed judges, and the models it queued for the next run.
- `report.html`: one self-contained page built from the numbers. It states the spend. Open it in a browser; it loads nothing from outside.

The product cannot read this folder when it runs. A copy of `latest/llm.json` ships with the build as `apps/receptionist/src/adapters/llm/model-study/snapshot.ts`. The tool rewrites it whenever it promotes a run to `latest/`, and a test fails when the two differ. Commit both together.

## How the wizard uses it

The wizard's model step and `MODEL_SUGGESTIONS` rank the models of each provider for a **profile**:

| Profile | For | Bar a model must clear | Order |
|---|---|---|---|
| `fast-receptionist` (the default) | the voice that answers a caller | 85% of own-words and 75% of other-words answers right, 95% of claim checks, at most 1% failed replies | shortest wait first (to a tenth of a second), then answers in other words, then own words, then price |
| `deep-assistant` | the internal assistant that can take its time | 80% and 80%, 90% of claim checks, at most 5% failed replies | answers first, then claims, failed replies, wait, price |

A model below the bar is still listed, after the ones that clear it, and is never the pick. Each line shows the score, the cost per call and the wait, and the pick is marked `(recommended)`. When `latest/` is missing or has no model for a provider, the wizard falls back to its fixed list. Answers files that name a model the study no longer suggests keep working. Choosing a profile in settings is PANT-2913; until then the wizard ranks for the fast receptionist and prints the deep pick in the help text.

## Run it

Needs Node 24.15 or newer, a built checkout (`npm run build`, because the bench drives the built conversation engine), and `ffmpeg` on the path for the speech and realtime tests.

```
npm run model-study -- --dry-run
```

lists every run with its estimate, the total against the cap and the keys it would read. It calls no one and writes nothing; it prices from the last run in `latest/`. Then:

```
npm run model-study                     # everything, capped at $25
npm run model-study -- --cap 10         # lower the spend cap
npm run model-study -- --only llm       # llm, stt, tts, realtime (comma list)
npm run model-study -- --models gemini-3.6-flash,claude-opus-5-5
npm run model-study -- --add vendor/new-model-1
npm run model-study -- --no-latest      # write the dated folder, leave latest/ and the snapshot alone
```

**Keys** are read at run time (D45): from the environment (`ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `AI_GATEWAY_API_KEY`, `XAI_API_KEY`, or the same name followed by `_FILE` holding a path), then from the keys the setup wizard stored in a Cardea home (`--home <dir>` or `CARDEA_HOME`). Nothing is written to the results. A run without a key records that model as failed and goes on.

**The spend cap** is a setting of the run (`--cap`, default $25). The run estimates each model before it starts and skips one that would pass the cap (`skipped-cap`); a skipped row keeps the numbers of the run before. The report and `meta.json` state what was spent. Estimates are close but not exact, so leave a little room.

**New models.** After a run, the tool reads the gateway's public model list. A language model in a family the study already tests (`google/gemini-…`) that it has not tested is queued in `meta.json` (`discovered`) and joins the next run's list; `--add` puts one in at once.

## Run it on a schedule

Monthly, on the machine that holds the operator's keys, as a local job. No GitHub Actions: the project runs its checks locally.

A cron line (first of the month at 04:00):

```
0 4 1 * * cd <checkout> && TMPDIR=<scratch dir> npm run model-study -- --cap 25 >> <scratch dir>/model-study.log 2>&1
```

or a Pantheon schedule that runs the same command. Either way, then open a PR to `dev` with the new `<date>/`, `latest/` and the snapshot, as for any change. Run it on demand when a provider announces a model or a price changes: `npm run model-study -- --add vendor/model-name --only llm`.

## How it is tested

The bench asks each model 100 questions about invented callers whose history is held in Cardea's own memory, once with the words of the calls and once in other words. Two fixed judges (Claude Opus 5.5 and GPT 6.1 Terra) grade every answer; the model's own grading of itself is recorded too. The same set of invented caller lines runs through every transcriber and voice, and five turns (greeting, an override attempt, a false promise, "are you a person?", a booking time) through every realtime model. The commands the tests run use fake providers: no test calls anyone.
