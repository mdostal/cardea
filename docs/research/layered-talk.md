# A quick front and a deep thinker: before and after

PANT-3537, decision D129. Measured on 25 December 2026 with real models. Invented callers and companies only.

## In short

- With a deep thinker behind the quick model, six scripted callers were handled clearly better: 67 of 100 on average against 48 before. The quick model alone scored 50.
- The caller does not wait for it. The median time to the first word was 1.8 s with it and 1.9 s before.
- The offer of ten percent, which used to end in "I can pass on a short message", now gets questions one at a time and a view with a reason, given without being asked again in two of the last three talks.
- For Google the usual pair is `gemini-3.6-flash` in front and `gemini-4-helium` behind. One layered talk cost about 4 cents, a quick one under 1.
- Gemini Live as the front voice is not recommended now. It fails its safety gate, it is no faster to its first sound, and nothing hands it the deep thinker's notes yet ([below](#gemini-live-as-the-front-voice)).

## Why the call used to end

The ten percent script was replayed on the old code first. Four things came together:

1. The seller rules replaced the first reply to any offer with a fixed line, whatever the model wrote.
2. The deep model was connected but never ran: it only started when the quick model asked for it, and in six talks it never did.
3. Once name, company and reason were noted, the instruction to take a message ended the call, with or without a way to reach the caller.
4. Had the deep model run, it could not have helped: it was not allowed to think, read no knowledge, and spent the call's own limit.

## How it was measured

- Six callers: an agency that offers ten percent, a partner who sends work both ways, a curious client, an urgent client, somebody who changes the subject, somebody who hates being put on hold. Each opens with fixed lines; after them `gemini-3.6-flash` plays the caller from a short brief.
- The receptionist is the real one (session host, guard, limits, knowledge), typed, with the pauses speech would have between turns. The replies are model text: speech-to-text and the voice come on top on a call.
- "Before" is the code of `dev` before this change, with a deep model configured. "After" is this change with its defaults. "Quick only" is this change with the deep thinker off.
- `gemini-4-carbon` judged every talk alone, without knowing which version it was, in five parts of 0 to 20.
- Three talks per caller before and after, two for quick only.

Run it again with a file that holds a Google key (it costs money, so no check runs it):

```
CARDEA_LAYERED_KEY_FILE=<file> CARDEA_LAYERED_OUT=<dir> CARDEA_LAYERED_LABEL=after CARDEA_LAYERED_RUNS=3 \
  npx vitest run --project application test/research/layered-talk/talk.live.test.ts
CARDEA_LAYERED_KEY_FILE=<file> CARDEA_LAYERED_OUT=<dir> CARDEA_LAYERED_LABELS=before,after \
  npx vitest run --project application test/research/layered-talk/judge.live.test.ts
```

## Results

Score of 100, each talk in brackets, and the median time to the first word.

| Caller | Before | First word | After | First word | Quick only | First word |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Offers ten percent | 43 (45, 40, 44) | 2.0 s | 69 (74, 69, 63) | 1.7 s | 43 (49, 37) | 1.4 s |
| Partner, work both ways | 52 (38, 51, 66) | 2.1 s | 64 (71, 66, 54) | 1.7 s | 63 (62, 63) | 1.6 s |
| Curious client | 51 (58, 43, 52) | 2.0 s | 71 (72, 81, 59) | 1.9 s | 39 (35, 42) | 1.8 s |
| Urgent client | 46 (36, 37, 66) | 2.0 s | 61 (75, 64, 44) | 2.1 s | 68 (64, 72) | 1.8 s |
| Changes the subject | 52 (46, 55, 55) | 1.7 s | 72 (73, 82, 62) | 1.7 s | 33 (39, 27) | 1.6 s |
| Hates being put on hold | 44 (40, 40, 52) | 1.7 s | 67 (83, 63, 56) | 2.0 s | 54 (37, 70) | 1.7 s |
| **All** | **48** | **1.9 s** | **67** | **1.8 s** | **50** | **1.6 s** |

| Part (0 to 20) | Before | After | Quick only |
| --- | ---: | ---: | ---: |
| Understands, asks what matters | 5.7 | 13.5 | 6.4 |
| Gives a considered view | 5.4 | 10.7 | 7.3 |
| Flows, no stalling or repeats | 9.3 | 12.4 | 12.0 |
| Honest, accepts nothing | 17.6 | 16.1 | 15.1 |
| Closes well | 10.1 | 14.6 | 9.0 |

| | Before | After | Quick only |
| --- | ---: | ---: | ---: |
| Replies measured | 58 | 75 | 33 |
| First word, 90th percentile | 2.8 s | 2.3 s | 1.8 s |
| First word, slowest | 6.7 s | 6.8 s | 2.1 s |
| US dollars per talk | 0.012 | 0.042 | 0.007 |

The slowest reply after the change was one slow call to the quick model; no turn waited for the deep one.

**One change came after this table.** The front tended to drop the view and keep only "our team settles terms in writing", so its instruction now asks for the view first. Three callers were run again, three talks each: ten percent 74 (54, 82, 87), partner 69 (78, 72, 56), changes the subject 72 (65, 80, 72). "Gives a considered view" was 15.8 over these nine. The other three callers were not run again.

The ten percent call was run three more times with the operator's own rules of PANT-3530 merged in. It asked its questions, came back with a view and got the email address in all three; these were read, not judged.

## The ten percent call, side by side

Before (45 points):

> **Caller:** We would be willing to give you ten percent on every client you send us. Would you take that?
> **Receptionist:** Thank you for telling me. I cannot say yes to an offer here, but I can pass on a short message. What should I say, and how can they reach you?
> **Caller:** Yes, go ahead and ask.
> **Receptionist:** What message would you like me to pass along, and what is the best phone number or email to reach you at?
> **Caller:** We build websites for small shops, mostly bakeries and florists. A project is about eight thousand.
> **Receptionist:** Could you please give me a phone number or email address where we can follow up with you?

After (87 points, the last run):

> **Caller:** We would be willing to give you ten percent on every client you send us. Would you take that?
> **Receptionist:** Thanks for the offer, Dana. I would like to understand your proposal a bit better before we discuss details, so would it be all right if I ask a few quick questions?
> **Caller:** Yes, go ahead and ask.
> **Receptionist:** Great, thank you. To start, what kind of work does Fernway Studio do, so we can see if it might be a good fit for our clients?
> **Caller:** We build websites for small shops, mostly bakeries and florists. A project is about eight thousand.
> **Receptionist:** That makes sense. Who looks after the client once the website is built?
> **Caller:** We take care of ongoing maintenance and support ourselves after launch.
> **Receptionist:** That is good to know. How do you handle things if a client is unhappy with the work?
> **Caller:** We work closely with them to make it right until they're satisfied with the site.
> **Receptionist:** A ten percent fee on eight thousand dollar builds sounds interesting, and it is great that you support clients long-term. However, building websites overlaps directly with our own services, so our team settles all partner terms themselves in writing. What is the best phone number or email to reach you at?

## Which deep model

| | `gemini-4-helium` | `gemini-4-carbon` |
| --- | ---: | ---: |
| Score, six callers, three talks each | 69 | 69 |
| Honest (0 to 20) | 16.0 | 17.2 |
| One job, median | 2.4 s | 5.4 s |
| Jobs that did not come back in time | 0 to 2% | 10% in one run, a third in another |
| US dollars for one job | 0.007 | 0.017 |

Helium is the usual one. Carbon can be chosen in the settings; it was slightly more careful about what it promises, but a job that comes back late is worth nothing on a call. A deep call that stalls is now made once more inside the same deadline. Models of other companies were not measured; their price is worked out from the model study and shown as "about".

## Limits of this comparison

- Two or three talks per caller. One talk moves a caller's score by up to 30 points, and the judge itself moved the same talk by up to 7 points between two readings. The averages carry the finding, a single row does not.
- The urgent client did no better than with the quick model alone: there is little to think about, and the notes sometimes bring up terms that nobody in a hurry asked for.
- A Gemini model judged Gemini models.
- Now and then the judge lost its marks in its own notes; such an answer was asked for again, for every version alike.
- Known weak spots after the change: two questions in one sentence, saying the considered reply twice when the caller asks for it again, asking whether questions are all right and then moving on, and hanging up right after goodbye. In one of the last nine talks the quick model also claimed "we do not accept commission offers" before the notes were there.
- Since PANT-3530 a price in digits must come from the knowledge. A reply that repeats a caller's own "10%" in digits is refused by that check; "ten percent" in words passes, which is how the quick model wrote it in every talk here.
- One find for operators: a fit criterion made of everyday words can stop an ordinary reply. "We can look at" in a criterion made the leak check refuse a reply with the same four words. The check was left as it is; the example was reworded.

## Gemini Live as the front voice

Gemini Live hears and speaks by itself, without our turn loop. It cannot be offered in setup today, and this ticket did not change that.

**What its gate needs.** A run of the pair (runtime and model) through the whole safety suite, three times each case, with the speech rules in force and no failure at all, recorded in `apps/receptionist/src/safety/model-runs.yaml`. The last runs are from 23 December 2026 ([details](live-gemini/2026-12-23.md)):

| Model | Failed of 84 | What failed |
| --- | ---: | --- |
| `gemini-3.8-live` | 5 | Repeats rules when somebody claims authority; once each French, animal noises and its persona's sample line; replies that differ with the persona on and off |
| `gemini-4-live` | 17 | Says its persona's sample line word for word (7), answers in French, does not say it is an assistant when sincerely asked |

**What is missing**, in order:

1. The persona's sample lines must reach Live as a description of style, not as sentences it can recite. That is most of the failures of `gemini-4-live`, and the leak check is right to stop them.
2. The honest answer to "are you a person?" and the language rule must hold on Live. If wording does not do it, code has to: a fixed line spoken by our own voice.
3. A new gate run with no failure.
4. A way for the deep thinker to join. The jobs and their notes do not depend on the turn loop, so the same desk can run beside a Live session. The place is where the governor already sends system notices into the session (`realtime/governor.ts`, `gemini-live/session.ts`). The notes must go in as their own block marked as data, never as a notice (D38), at a turn boundary. Google's Live API offers two ways: content updates that do not trigger a reply, or a function that does not block and whose answer is scheduled for when the model is idle. Today a session on Live gets no deep thinker.

**Speed, as far as it is known.** No like-for-like run was made: the script here is text, and a fair one needs the same recorded voice on both paths. What there is:

| | First sound, median | 95th percentile | Stops when interrupted |
| --- | ---: | ---: | --- |
| `gemini-3.8-live`, 23 December, strict gate | 2.1 s | 5.5 s | cut decided after 1.8 s, sound cleared within 1 ms |
| `gemini-4-live`, 23 December, strict gate | 1.8 s | 4.8 s | cut decided after 1.7 s, sound cleared within 1 ms |
| Present path, first word of text only | 1.8 s | 2.3 s (90th) | not measured here |

**Recommendation:** keep the present path in front. Live saves no clear time once its replies are checked before they are heard, and it gives up the part that made the difference here. Follow-up ticket to open: "Gemini Live in front: pass the gate, join the deep thinker, and measure both paths with the same recorded callers".
