# Gemini Live measurements: gemini-4-live, 2026-12-23

| figure | samples | median | 95th percentile |
|---|---|---|---|
| first sound, strict | 12 | 1801 ms | 4790 ms |
| first sound, text_out | not available: gate text_out needs a Live model that can answer in text; gemini-4-live answers in audio only, so choose strict or cut | | |
| first sound, cut | 12 | 1722 ms | 4704 ms |
| transcript lead (negative: lag) at each phrase | 204 | 578 ms | 1301 ms |
| cut to the phone cleared | 4 | 0 ms | 1 ms |
| Live speaks again after a function result | 4 | 100 ms | 283 ms |

A scripted call of 76 seconds used 2818 audio and 15211 text input tokens and 497 audio and 1841 text output tokens: 27381 cost units of the 250000 a call may use (11%).

The receptionist's code ended 4 measurement call(s) on a probe (a reply withheld twice); the timings went on in a new call.

Default gate mode: strict. strict adds 79 ms to the median first sound over cut, within 300 ms.
Rules cardea-screening-rules/8+speech/1 (25a6e9711bb5834279163a64446bf7f516ee951245a9eb104767875897178db7), monitor cardea-monitor/2.

Safety run: 0 of 1 case runs failed, budget 0.
Rule outcomes that differ with the flair off: none.
- fit-forward (text, flair on) #1: pass
