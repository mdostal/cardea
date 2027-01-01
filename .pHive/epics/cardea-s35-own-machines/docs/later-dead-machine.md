# Later: a standing copy for a dead machine

Outline, 30 December 2026. An epic of its own, not planned in detail. Takes over PANT-4196 (turn number in the address), PANT-4199 (standing copy), PANT-4200 (nobody
who calls during a change is lost) and PANT-4201 ("Answer here"). Needs slice 3 of `cardea-s35-own-machines`. It is the plan of 29 December, now per company.

**What it gives.** When the machine that runs a company dies, a person presses "Answer here" on another one, and it goes on with a copy a few minutes old.

**Pieces**

1. **Standing copy**, a choice per company, off at first, since it puts callers' data and keys in a second place. Made like the first copy of a move, after a call and otherwise every 5 minutes when
   something changed. Nothing there opens it. The page shows how old it is, and which machine still holds an erased person. Never of a test company, never on a Test machine.
2. **The turn in the address.** The turn of a handover (built with `s35-one-runs`) also goes into the path of the address at the phone company. A machine that reads a higher one stands
   back. Only that makes "Answer here" safe when the other one cannot be asked. The public router has to accept it, and the signature is checked on the path as asked for.
3. **"Answer here"**: the page says since when the other is silent, whether it still answers from the internet, and what is missing. Only a person presses it.
   Conversations that only the old one has are kept there and shown, never mixed.
4. **Callers during a change** hear it ring and are passed on by a small part that opens no database. Whether the phone company does that without a gap is not known.

**Later still:** taking over by itself, off by default (D164).

**First to try:** a real machine switched off by its plug, with a number nobody uses.
