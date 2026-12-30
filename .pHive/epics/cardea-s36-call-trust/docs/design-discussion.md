# What backs up this caller

Plan for the operator, 29 December 2026, revised after the grill (`grill-record.md`; the answers are at the end). Nothing
is built before it is read.

## Goal

After a call the operator sees in one line, with its reasons, how much stands behind who the caller said they were: the
network's check, the kind of line, whether the listed name fits, earlier calls. Over time it shows whether that line was
worth anything, against the operator's own marks.

It answers "is there anything behind it?", not "is this a good caller?". A client on an internet line can have nothing
behind the number, and a pushy seller can have everything. So the operator's own opinion (always list, never list, marks)
stands **beside** the result and never inside it. Otherwise the comparison would measure the opinion against itself.

## What exists already

- The network's check (`number_check`) with a second reading up to about three minutes after the call (PANT-4167), the
  listed name, the number, and the "Who called" card with its sentences (PANT-4169).
- Always and never lists (`screening/through.ts`), matched on the always side only for a vouched number.
- Earlier calls by contact id. The id comes from the number alone, so a forged number carries its owner's id.
- `calls.review` marks the receptionist's work. Nothing marks whether the call was wanted.
- A switch per line at the phone company: the name lookup (`numbers.name_lookup`).

## 1. What kind of line it is

`NumbersAdapter.lineType?(e164)`: `mobile`, `fixed`, `voip`, `toll_free` or `unknown`, with company, country and whether the
number was brought over. First adapter: Plivo Lookup, USD 0.004 per request (its page, read 29 December 2026).

- **Off by default.** One switch per line with the price beside it and this sentence: "Each new caller's number is sent to
  your phone company once more, to ask what kind of line it is."
- **Only the company that carried the call is asked.** Never another one. This amends D157 ("the number is kept on the
  operator's machine and nowhere else"): proposed decision **D162**.
- Asked while the call runs, never waited for. A failure is "not known"; not repeated for that call.
- Kept in the receptionist's own file for 30 days under the id from before linked phones are joined, so that a person's
  mobile and office line stay apart. The existing erase and the existing sweep both get a step for it.
- Not asked for a hidden number, a number of the install, or one that is no valid number.
- At most 100 requests a day per line (a setting), so a flood of made-up numbers cannot run up a bill.
- The company's name is outside text: marked, cut short, never given to a model.
- An account that may not use Lookup answers 403. The switch then says so and goes off.

## 2. The result

Pure code, no model. Four results: **backed**, **partly backed**, **nothing behind it**, **not known**.

| Fact | Points |
|---|---|
| The network verified the number | +2 |
| The network says it is not verified | -1 |
| The network's check is missing | 0, does not count as a fact |
| Listed name fits the name they gave | +1 |
| Listed name differs, or none came | 0, said in words |
| Earlier calls on another day, all verified, and this one verified | +1 |
| Earlier calls, but one of them or this one not verified | 0, "this number has called before" |
| Internet line, or a toll-free number that calls | -1 |
| Mobile or fixed line | 0, said in words |
| Hidden number | -1 |

No counting fact: **not known**. Sum 3 or more: **backed**. 0 to 2: **partly backed**. Below 0: **nothing behind it**.

All sums that can occur: verified gives 1 to 4, not verified gives -2 to 0, check missing gives -1 to 1, hidden gives -1.
So nothing is "backed" without the network's check, and a listed name alone can only reach "partly". Always and never
list, marks on earlier calls and another call-back number are listed under it in words.

**When.** Made once, when the network's second reading is done or given up, and then kept as it was, with the version of the
table and the codes of its facts (no names, no numbers). Until then the card says "still checking". A new table applies to
new calls; old calls can be counted again from the codes.

**The name they gave.** Today it is kept only with a message or a booking. The name the receptionist understood is kept with
every call, under the same retention as the transcript. "Refused to say who" is not a fact: nothing stores it, and it cannot
be told from "was never asked".

**What it never does.** It does not refuse, shorten or end a call, ring or hold back a phone, unlock memory, private facts,
being put through or a booking change. It is given to the operator's screens and to API and MCP clients with
`read_sensitive` only. The test follows the value, not the import: a call with a planted result runs through a whole
conversation, a note, a briefing and a follow-up, and no request to a model may hold it.

## 3. What the assistant may know of the listed name

Recommended: **nothing.** The idea was a yes or no, "matches what they said". A listing is often old, a "no" would make the
assistant colder to an honest caller, a "yes" proves nothing, and there is nothing it should do differently in either case.
If it is wanted later: only "matches", never "differs", never the text, off by default.

## 4. The operator's mark, and the comparison

- One question on a call: **"Did you want this call?"** Yes, No, Spam. One press, changeable. Operation `calls.wanted`,
  scope `write`. A mark set by an AI client is kept as such and left out of the comparison.
- `conversations.list` gets two filters, `wanted` and `backed`; Insights counts with those filters like all its figures.
- Insights: for each result, how many marked calls were wanted, not wanted, spam. Under 20 marked calls it says how many are
  missing and shows nothing.
- **When to drop it:** after 50 marked calls, if "nothing behind it" was unwanted no more often than "backed" (less than
  20 points apart), Insights says "This tells you little about your calls" and offers to hide it.
- Nothing learns by itself.

## Not in it

Blocking, spam lists of other companies, reporting numbers, voice recognition, anything a caller could hear of.

## Risks

- People read more into it than there is. Hence words and reasons, no number, no red.
- Lookup is known from its page only; no request was made.
- The marked calls are not a fair sample. The page says how many of the calls were marked.

## Open questions, with the default taken

1. In the list too? Default: no, on the call and as a filter.
2. Said at put-through ("nothing behind it")? Default: no; the announcement stays short.
3. Line type off by default? Default: yes, it costs money and sends the number once more.

## Answers to the grill

| Finding | Answer |
|---|---|
| V1 | One fact, not two; the always list is out of the sum |
| H1 | History counts only between verified calls |
| H2 | Points, limits and all reachable sums are in section 2 |
| H3 | "Refused" is dropped; the understood name is kept with the call; the name match moves to the service |
| H4 | Kept in the receptionist's file, under the id before linking, with erase and sweep |
| H5 | Made once after the second reading; that one is compared |
| U1 | Opinions are out of the sum; a rule for dropping it |
| U2 | Codes of the facts are kept, no words |
| C1 | Only the carrying company; D162 amends D157 |
| C2 | Operations, scopes and filters named; `numbers.line_type`, with the daily limit, needs approval like `numbers.name_lookup` |
| P1 | `read_sensitive` only; the test follows the value |

## Stories

1. `s36-name-kept` (medium): the understood name with every call; the name match in the service.
2. `s36-wanted` (medium): the mark, its filter, one press on the call.
3. `s36-line-type` (high): Plivo Lookup, switch, limit, storage, erase, sweep. Depends on nothing.
4. `s36-backed` (high): the result, kept once, on the card, with the value test. Depends on 1 and 3.
5. `s36-compare` (medium): filter and Insights. Depends on 2 and 4.
