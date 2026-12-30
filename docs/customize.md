# Customize an assistant

PANT-3532. `/ui/roles/<assistant>/customize` is one page for how an assistant comes across: its voice, its persona and its character, with a talk beside them. Nothing on it changes what the role may do. Reach it from **Customize it** on Home and on the start page's Connect place, from the assistant's own page, from its call card and from Settings.

The talk on the page, by voice or by typing, uses what is on the page, saved or not. Change something, talk again, and hear the difference. Such a talk is a practice conversation and stores no assistant.

| Part | What you can do |
| --- | --- |
| Voice | Pick a speech provider, then a voice. **Play** speaks a line in it before you choose. Filter by the provider's own words (warm, soft, bright). A provider with no key says what it needs and takes the key there. Under **More**: any voice id the provider does not list, the speech model, how it speaks, and the line you hear. |
| Persona | Start from one of ten and change any word, or write your own. The format is in [persona-format.md](persona-format.md). |
| First words | What it says first on a call and in a meeting, and its answer to "are you a real person?" ([settings.md](settings.md#first-words)). |
| Greetings | Lines it varies between, so it does not open every call the same way (PANT-3657). Switch each line or each kind on or off, press **Suggest some** for ideas in its manner, add the ones you like and save the list with one yes. See [assistants-and-roles.md](assistants-and-roles.md#greetings). The talk on this page still opens with its first words. |
| Background sound | A quiet room behind the voice (PANT-4293). Play each one under the voice in phone quality, set how loud it is, or add one of your own. See [room-sound.md](room-sound.md). |
| Character | None, one of this install's, the one that comes with Cardea, one from Flayr or one from a folder on Cardea's computer. |
| Who answers | One line says who answers for the role and leads to the Assistants page, where it is changed; nothing about who answers is set here (PANT-3614). **Make a copy with another voice** makes a second assistant with the same persona; put it on the role on the Assistants page. |

The page keeps no list of providers or voices. Both come from the speech adapters of the build (`voices.providers`, `character.voices`), so a new adapter shows up by itself.

A new sample costs what the provider charges for one line, and the page says about how much. The same line in the same voice is kept, so hearing it again is free. The figures and their source are in `apps/receptionist/src/adapters/prices.ts`.

**Save** asks once for the voice, the persona and the character. First words, greetings, background sound and how it thinks each have a button of their own; the save box names every part that holds something not saved. A signed-in person says yes on the page (D110); an AI client only creates the pending approval (D41). Changing something after asking withdraws the question from the page, so what you approve is what you see.

## Which voice speaks in a browser talk

The voice on the page, or the stored one on the Talk page. If the receptionist has its own local voice pair and that provider has the voice, the pair speaks. Otherwise the talk runs over the Google key, which listens, and any speech provider with a key and WAV sound speaks. A voice you are trying is never swapped for another one: if it cannot be spoken in the browser, the page says so. A speech server of your own is never left for a cloud service.

Phone calls keep the voice of the phone line's own setup; see [assistants-and-roles.md](assistants-and-roles.md).

## The same from a terminal or an AI client

```sh
cardea character voice-providers studio                 # voices.providers
cardea character voices studio --provider google        # character.voices
cardea character sample studio Puck --provider google --style "Slow and warm"
cardea assistants starters                              # assistants.starters
cardea assistants set ada --name Ada --voice-provider google --voice Puck
cardea assistants greetings suggest ada                 # assistants.greetings.suggest
cardea roles assign studio --audience outside --default ada --allow bo \
  --pick mix --weight ada=1 --weight bo=1 --keep no --turn week
```

The API and MCP have the same operations. `talk.start` takes the assistant to try in `trying`; a talk lives in the running service, so the command line form needs `cardea mcp` or the API.
