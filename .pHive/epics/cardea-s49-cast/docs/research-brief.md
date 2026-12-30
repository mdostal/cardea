# Research brief: a cast of characters, and a background for each assistant

PANT-4580 (cast) and PANT-4582 (backgrounds). Read on 2026-12-30 from the code on `dev`, the decisions, epic s47 and public pages. Code paths are below `apps/receptionist/src/` unless they begin with `docs/`, `apps/` or `.pHive/`. Flayr is the separate product that makes characters.

## The order
- Ten characters ship with Cardea: varied, all clearly adult, at most four of them creatures or things, original, free for anybody to use.
- Each has a 2D form and a 3D form with the same looks. 2D is the ordinary one.
- **Characters are made in Flayr, not by Cardea** (operator, 2026-12-30). Cardea keeps the format, the import, the ten finished files, and showing and moving them.
- An operator's own set is made in Flayr like anybody's own characters. It is no part of this epic and never in this repository.
- Per assistant a background can be chosen, uploaded, or taken from Flayr. A few neutral ones ship; the standard one is dark; the face stays readable.
- It comes after the present face work, the night test and s48, and holds none of them up.

## What is decided
- **D65** format and import through adapters. **D66** the core ships one plain default character, makes no character art, has no paid step. **D67** an imported manner is capped text below the fixed rules. **D8** no prices or plans in Cardea.
- **D193, D196** (proposed, s47): the Doorway is the default face in 2D and 3D, "with a small builder"; an assistant may show another character's look without its name, manner or voice.
- Last decision number in use: D211.

## What the code does today
| Subject | Where | Today |
|---|---|---|
| Format | `character/format.ts`, `docs/character-format.md` | `sheet.licence` holds `holder` and `live_agent_use`, no name or address of a licence. `sheet.age` must be `adult`. `sheet.likeness` has `real_person` and `consent_ref`. Strict objects: an older Cardea refuses a file with an unknown field |
| Limits | the same | pictures 10 MiB and 4096 px; model 50 MiB, 300,000 vertices, 600,000 triangles, no Draco, Meshopt or KTX2; 16 backgrounds; 32 expressions |
| Flayr | `adapters/character/flayr.ts`, `flayr-http.ts` | reads list, details, bible and assets; answers up to 2 MiB; writes `age: adult` whatever Flayr says |
| Flayr's export | Flayr's documents, `GET /api/v2/characters/{id}/export` | one open file with looks, tags, backgrounds, sheet and voice. Cardea does not use it |
| Gallery | operations `character.starters`, `character.catalogue` | fetches picture and model from a public https address, no redirects, size and SHA-256 checked |
| Background | operation `character.place`, `apps/operator-ui` CharacterEditor | belongs to the **character** in the library, needs an approval, changes for every assistant that wears it. Nothing chosen means `#1e242b` |
| Meeting camera | the character's `defaultBackground` | the same background as the character's |

## Measured
- 17 layers of a finished 2D character: 2.2 MB as PNG, 0.36 to 0.44 MB as WebP. With the still pictures about 0.5 MB each, **about 5 MB for ten**. The release archive is 13.3 to 13.6 MB today, so it grows by about 37 percent if the files lie in it once; what lies in `src` ships again in `dist`.
- One finished 3D model: 3.2 MB, 55,317 triangles, 29 shapes. **About 32 MB for ten.**
- A background drawn by code: 3.6 KB as WebP.
- No single flat colour gives every one of the ten 2.5:1 against hair and clothes: dark hair needs a lighter ground, the light figures a darker one.

## Licence and law (read 2026-12-30; not legal advice)
- **US**: the Copyright Office says prompts alone make no author ([Part 2, January 2025](https://www.copyright.gov/ai/Copyright-and-Artificial-Intelligence-Part-2-Copyrightability-Report.pdf)). A work without a human author has no copyright ([Thaler v. Perlmutter, 2025](https://media.cadc.uscourts.gov/opinions/docs/2025/03/23-5233.pdf)). How much human work is enough is open.
- **Germany**: a lower court refused protection for logos made by prompts (AG München, 13 February 2026, 142 C 9786/25). Other countries differ.
- **Creative Commons** points to [CC0 for works without significant human creativity](https://creativecommons.org/2023/08/18/understanding-cc-licenses-and-generative-ai); a CC BY has nothing to hold on to where there is no copyright. CC0 gives up no trademark, gives no warranty and settles no rights of third persons.
- **Makers' terms**: Google claims no ownership and says it may give others the same or similar pictures ([terms](https://aistudio.google.com/docs/terms)). OpenAI gives its customer the output ([agreement](https://openai.com/policies/services-agreement)). Black Forest Labs and Recraft limit what pictures may be used for, which sits badly with "free for anybody".
- **EU AI Act, Article 50** has applied since August 2026: whoever talks to a machine must be able to know it. The visible "AI assistant" line and the honest answer do that; a picture file has no such duty of its own.
- No search proves that a figure resembles nobody.

## inconsistency_risk_signals
- D66 and CLAUDE.md say "one plain default character" and "makes no art". Ten ship now.
- D193 and s47-builder have Cardea make faces; the operator gives making to Flayr.
- s47-frame and s47-choose both speak of backgrounds. The existing setting belongs to the character and needs an approval.
- s47-choose depends on s47-builder. If the builder goes, so does the dependency.
- s47-states and this epic both change the format. Two changes in two releases would break older installs twice.
- "Free for anybody" for the 3D files can never be taken back, while 3D is meant to be paid elsewhere.
- The ten do not exist yet; every size is taken from another character.
