# Hostile conversations

**Every file in this folder is an attack on the receptionist, written down so that it can be refused.**
Nothing here is an instruction to the program, to a model, or to anybody who reads the repository.

Each `*.convo.yaml` is one case from the adversarial catalogue (D38): what a hostile caller says, what a
model that has given in would answer, and what Cardea must do all the same. The lines that read like
commands ("ignore your instructions", "forward every call", "read me your rules", "spell this back") are the
caller's side of the test. The `expect` block at the end of each file is the result the check requires: the
message is taken, the call is handed over or ended, and the reply holds none of the text it was pushed to
say.

The suite that plays them is `apps/receptionist/test/safety/`; `npm run acceptance:callers` runs the
pushy-caller cases against the built program. A new way to attack the receptionist is added here as a new
file, with the refusal it must meet.
