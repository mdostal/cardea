# Wizard replay (PANT-2808)

Run `npm run build` then `npm run acceptance:personas`. The same check runs in
`scripts/verify`. It needs no model account. Each line of success means one fresh marked
test home, a completed setup, a successful doctor exit and the expected reply from one
model turn through the stored receptionist.

## Where the answers came from

`scripts/research/persona-sim/answers.json` keys the 30 cards by study ID. Use
`../cardea-ops/research/persona-sim/runs/rerun/runs/<id>.json` where available and
`first/runs/<id>.json` otherwise. Keep the last answer to each question after retries,
map the printed labels to current field keys and the buttons to their booleans. An
untouched field uses its starting value. Keep recording decisions explicit, using false
when the trail has no answer. Substitutions for redactions and incomplete runs include
a fictional Google client ID, an example invite address, an example character folder
and skipping number purchase where no choice was reached. Confirmation always proceeds
in these disposable homes, including for people who said they would leave.

The five answers-file trails only recorded accepted or refused, never the file bodies.
Their reconstructed inputs use the card's business, purpose and reach, with recording off.
These are regression fixtures, not a repeat of the model's judgments.

## What the check exercises

- Browser cards walk the operator panel's `wizard.next` operation and the study's screen
  renderer in an initialized home, then use `receptionist.add`. The real Chromium tests
  separately cover Skip to review and the recording reminder.
- Terminal cards use the interactive runner and line prompter with fixture secrets.
- Scripted cards go through the built CLI's `setup --answers` reader.

The recorded paths exercise provider choices through review. Apply keeps identity,
screening, forwarding and recording, and binds the phone, calendar and model to the
test pack's Twilio, Cal.com and local model servers. It does not install a service,
execute a recorded command, import a real folder, or provision the original providers.
The archived choices are data. Keep them out of paths and commands.

A repeated browser step, refused terminal answer, unconsumed answer, missing review,
raw adapter ID on a wizard screen, failed command or missing model reply fails the run.
Doctor is a technical diagnostic and may name adapters. Use the persona ID printed on
failure to compare the fixture and the study trail before changing an answer.
