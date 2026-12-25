Checked 24 December 2026 (PANT-3454). The founder wants Cardea (and Atrium) to offer a library of base bodies as the default talking 3D character: a customer picks one, then changes its shape, colours and textures. This page shortlists who could supply the bodies, under what licence, and how a library fits the character decisions. The partner is the operator's choice; nothing here is built yet.

## What a body must carry

The live face (`apps/receptionist/src/character/live-face/`, see [live-face.md](live-face.md)) already reads glTF, GLB and VRM 0.x and 1.0, and binds VRM presets, VRoid, VRChat, ARKit and OpenXR names. A body qualifies when it has:

- the mouth shapes (VRM `aa ih ou ee oh`, or ARKit `jawOpen`, `mouthFunnel`, `mouthPucker`, `mouthSmile*`, `mouthStretch*`) and a blink, or
- a jaw bone, once PANT-3455 (puppet jaw for models without face morphs) lands;
- no Draco, Meshopt or KTX2 packing, every texture inside the file, at most 50 MiB (`docs/character-format.md`).

## Candidates

Licence facts are from the sources named; "not verified" means no first-party terms were read.

| Source | Kind | Face shapes | Licence and cost | Fit |
|---|---|---|---|---|
| **VRM Consortium sample "Seed-san"** | 1 humanoid, VRM 1.0, 34,059 vertices | All VRM presets: `aa ih ou ee oh`, blink (both and each eye), happy, angry, sad, relaxed, surprised, look up/down/left/right. No jaw bone. | VRM Public License 1.0. The file's own meta (read from the file): `commercialUsage: corporation`, `allowRedistribution: true`, `modification: allowModificationRedistribution`, `creditNotation: required`. Free. | Ready now as humanoid 1. Must credit "Seed-san model by VirtualCast, Inc." wherever it is shown. |
| **VRoid Studio** (pixiv) | Free desktop maker, exports VRM | VRoid `Fcl_*` shapes, which the live face already binds | VRoid's guidelines (quoted by the search result; the page itself returned 403 to the fetch) let anyone sell or use commercially models, meshes, textures and presets made in VRoid Studio unless a special clause applies. The base models are not CC0. Some old sample avatars (AvatarSample D–G) are CC0 per mirrors of a pixiv help page; not verified first-hand. | Best free humanoid tool. A partner would make 2–6 bodies in it, then we ship the VRM files. Needs the guidelines page read in a browser before shipping. |
| **MakeHuman / MPFB2** | Open-source Blender add-on, realistic humans | Face rig and expression targets. ARKit naming not verified; would need converting to VRM or GLB with named shapes in Blender | Core assets CC0 ("do not need to pay anything, include any copyright notices nor give attribution", MakeHuman licence page). Some community packs are CC-BY. Code is GPL, which does not reach the exports. | The CC0 fallback the ticket asks for. Needs a Blender pass on dragon, not on hive. |
| **Avatar SDK (MetaPerson)** | Selfie or editor to full-body avatar, GLB/glTF/FBX | Facial blend shapes and visemes in exports (release notes 1.34.0, 2026-03-26); ARKit names not verified | Pro $800/month for 1,000 avatars; iframe needs Pro, REST API and offline need Enterprise. Commercial terms not published in the results; not verified. | A real partner with an API and a customiser. Paid, so under D8/D66 it belongs in a maker (Flayr or Atrium), not in Cardea. |
| **Avaturn** (Goodsize) | Selfie to stylised avatar, SDKs | ARKit shapes and visemes per third-party listings only | Pro reported at $800/month for 1,000 avatars plus $0.15 each. Terms page returned 404; not verified. | Same as MetaPerson; second choice. |
| **Reallusion Character Creator** | Paid desktop maker | ARKit-compatible face profile (not verified here) | Content EULA forbids distributing content to third parties; games and apps need the Extended License, and app integration needs a written redistribution licence. | Poor fit for a shipped library without a negotiated licence. |
| **MetaHuman** (Epic) | Realistic humans | ARKit-style face rig | Licensed for use with Unreal Engine; the June 2025 EULA update added limits on use with AI. Use in a browser WebGL face outside Unreal is not supported by anything found. | Rule out. |
| **Ready Player Me** | was a hosted avatar API | ARKit and visemes | Bought by Netflix 19 December 2025; public service and API shut 31 January 2026. | Gone. |
| **Quaternius monster packs** | CC0 low-poly creatures, glTF | No face shapes found; animated with bones | CC0, free. | Candidate creature only with PANT-3455's jaw fallback, and only if a pack has a jaw bone. Not verified. |

No ready-made creature or mascot with ARKit or VRM mouth shapes and a permissive licence turned up. The creature body has two routes: commission or make one (in VRoid, Blender or with a partner) with the VRM shapes, or take a CC0 creature with a jaw bone once PANT-3455 is merged. Ember, the dragon from the first roster (D70), is the obvious first creature.

## How a library fits the decisions

D65 says Cardea defines the format and imports characters through adapters; D66 says Cardea generates no art, has no paid step, and the core ships one plain default character. A library of bodies touches both:

- **Shipping a few free bodies** (Seed-san, two or three VRoid-made or MPFB2 bodies, one creature) is closest to the existing default character. It needs D66 amended from "one default character" to "a small set of default bodies", with each body's credit line kept in its `source.json` and shown on the character page.
- **A partner catalogue** fits as a new `character.*` adapter (like `character.flayr`), so the bodies are imported into the library (`apps/receptionist/src/character/library.ts`) rather than committed to the repository.
- **Changing shape, colours and textures** is making a character. Under D66 that belongs in a maker: Flayr or Atrium owns the customiser and the partner contract, and Cardea imports the result. Cardea could still offer a colour tint as a setting without making art, but that is a separate decision.

## Recommendation

1. Start free: Seed-san as humanoid 1 now; a second humanoid from VRoid Studio or MPFB2 (made on dragon, which has Blender); Ember as the creature, with VRM mouth shapes if a maker supplies them, or the jaw fallback (PANT-3455).
2. Pick one paid partner for the customiser in Flayr or Atrium: MetaPerson first (API, GLB, visemes, published prices), Avaturn second, after their commercial terms are read.
3. Amend D66 so the core may ship a small set of credited default bodies.

## Needs the operator

Settled on the ticket (24 December 2026): the paid customiser belongs in Flayr or Atrium (D8, D66), not in Cardea. The body library comes after the moving faces (PANT-3428 to PANT-3432) and does not hold up the first release. Until the founder answers, the plan is free bodies only.

Still open for the founder:

- A paid partner for the customisable bodies (MetaPerson or Avaturn), or free bodies only.
- Whether D66 may be amended so Cardea ships a few credited free bodies, or whether the bodies always come through a maker adapter.

## Sources

- Seed-san: `vrm-c/vrm-specification/samples/Seed-san` on GitHub, its README and the meta inside `Seed-san.vrm`; [VRM Public License 1.0](https://vrm.dev/licenses/1.0/).
- [MakeHuman licence](https://static.makehumancommunity.org/about/license.html), [MPFB2](https://github.com/makehumancommunity/mpfb2).
- [VRoid Studio guidelines](https://vroid.com/en/studio/guidelines) (403 to the fetch), [VRoid CC0 models mirror](https://opengameart.org/content/vroid-studio-cc0-models).
- [Avatar SDK pricing](https://avatarsdk.com/pricing-cloud/), [MetaPerson release notes](https://docs.metaperson.avatarsdk.com/business-integration/release_notes/desktop), [avatar platforms in 2026 (a vendor's post)](https://avatarsdk.com/blog/2026/08/31/avatar-platforms-2026-whos-alive-whos-gone/).
- [Reallusion content EULA](https://www.reallusion.com/Content/EULA/EULA.htm), [Reallusion content policy](https://www.reallusion.com/license/content.html).
- [Unreal Engine EULA change log](https://www.unrealengine.com/en-US/eula-change-log/unreal).
- [TechCrunch: Netflix acquires Ready Player Me](https://techcrunch.com/2025/12/19/netflix-acquires-gaming-avatar-maker-ready-player-me/).
- [Quaternius Ultimate Monsters Pack](https://sketchfab.com/3d-models/ultimate-monsters-pack-fd72e114d119488da71fe3a16f216c4f).
