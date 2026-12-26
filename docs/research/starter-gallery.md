Checked 25 December 2026 (PANT-3535). An operator with no character of their own needs ready ones to start from, beside Flayr and a folder of their own. Cardea makes no art (D66, D67): it links to or downloads what others made, when the operator asks. This page lists sources of ready 2D and 3D characters and their licences. It also lists which sources the bundled starter catalogue (`apps/receptionist/src/character/starters/catalogue.yaml`) uses.

Every licence below was read on the source's own page on 25 December 2026. WebFetch got 403 from kenney.nl, opengameart.org and the vroid.com pages, so those pages were fetched again with curl and a browser user-agent. For Seed-san and 100Avatars, one model file each was also downloaded and the licence fields inside it were read. "None found" under referral means the source's pages showed no referral or partner programme. It does not prove there is none.

## Sources

| Source | Kind | Licence (page read) | Commercial | Change | Redistribute | Credit | Referral or partner programme | Paid items |
|---|---|---|---|---|---|---|---|---|
| **VRM Consortium Seed-san** ([folder](https://github.com/vrm-c/vrm-specification/tree/master/samples/Seed-san)) | 3D, one VRM 1.0 model, about 10.9 MB | VRM Public License 1.0 ([vrm.dev/en/licenses/1.0](https://vrm.dev/en/licenses/1.0/)). The file's own meta: `commercialUsage: corporation`, `allowRedistribution: true`, `modification: allowModificationRedistribution`, `creditNotation: required` | Yes, companies included | Yes | Yes, changed copies too | Required: "Seed-san model by VirtualCast, Inc." with the licence and its link | None found | No |
| **Polygonal Mind 100Avatars** via **Open Source Avatars** ([opensourceavatars.com](https://opensourceavatars.com/en), [projects.json](https://github.com/ToxSam/open-source-avatars/blob/main/data/projects.json)) | 3D, 300 VRMs (series R1–R3) on Arweave | CC0 in `projects.json` and in a model's own meta (`licenseName: "CC0"`, author Polygonal Mind) | Yes | Yes | Yes | Not required | None found | No |
| Open Source Avatars, other collections | 3D VRM: Halloween Rising, Xmas Chibis, Grifters, ToxSam, NeonGlitch86, VIPE Heroes | Per collection in `projects.json`: CC0, except VIPE Heroes (CC-BY) | Yes | Yes | Yes | CC-BY: required | None found | No |
| **Kenney** ([kenney.nl/support](https://kenney.nl/support)) | 2D and 3D game assets, characters included | CC0: "all game assets on the asset pages are public domain licensed (CC0)" | Yes | Yes | Yes | Not required; "Kenney" is welcome, without the logo | None found (a donate link only) | An all-in-one bundle on Steam, itch.io and Epic, sold by Kenney |
| **Quaternius** ([faq](https://quaternius.com/faq.html)) | 3D low-poly packs, characters included | CC0 or "QAL", per kit | Yes | Yes | CC0 kits yes; QAL "does not allow direct reselling" | Not required | None found | Patreon for custom requests |
| **Open Peeps** ([openpeeps.com](https://www.openpeeps.com/)) | 2D hand-drawn people, PNG and SVG | CC0 | Yes | Yes | Yes | Not required (by Pablo Stanley) | None of its own; the page carries Lummi links with tracking tags | Not stated; downloads go through Gumroad |
| **Humaaans** ([humaaans.com](https://www.humaaans.com/)) | 2D mix-and-match people, SVG | CC0 | Yes | Yes | Yes | Not required (by Pablo Stanley) | None of its own; Lummi and Webflow links with referral tags | No |
| **DiceBear** ([dicebear.com/licenses](https://www.dicebear.com/licenses/)) | 2D SVG avatar styles | Per style: 50 CC0, 14 CC BY 4.0, 1 MIT, 4 under the artist's own terms | Yes for CC0, CC BY and MIT styles | Yes | Yes for CC0, CC BY and MIT styles | CC BY styles: the named artist | None found | No |
| **VRoid Hub** ([conditions of use](https://developer.vroid.com/en/guidelines/conditions_of_use.html), [terms](https://hub.vroid.com/en/terms)) | 3D VRM uploads | Set per model by its creator; the API returns them (`vrm_meta.commercialUsage`, `allowRedistribution`, `modification`, `creditNotation`) | Per model | Per model | Per model | Per model | None found | Creators sell through BOOTH |
| **Sketchfab** ([licenses](https://sketchfab.com/licenses), [download API guidelines](https://sketchfab.com/developers/download-api/guidelines)) | 3D glTF and GLB | Creative Commons per free model; Standard or Editorial licence for store items | Per model (Standard: yes) | Per model | Store items: not "as a stand-alone file" | "The Creative Commons license and attribution must follow the asset everywhere it is used." | None found | Creators sell in the store |
| **Fab** ([fab.com/eula](https://www.fab.com/eula)) | 3D marketplace | Fab Standard License, or CC-BY per item | Yes | Yes, to use them in your projects | Not "for free on a standalone basis" | Standard: not required | None found (fab.com/affiliates answered 404) | Yes; the page does not say who sells |
| **OpenGameArt** ([faq](https://opengameart.org/content/faq)) | 2D and 3D, mixed | Per item: CC0, CC-BY, CC-BY-SA, OGA-BY, GPL | Per item | Per item | Per item | Suggested: `"[asset name]" by [author name] licensed [license(s)]: [asset url]` | None found | No |
| **LPC character generator** ([repository](https://github.com/LiberatedPixelCup/Universal-LPC-Spritesheet-Character-Generator)) | 2D pixel sprite sheets | Per image (CC0, CC-BY, CC-BY-SA, OGA-BY, GPL), listed in `CREDITS.csv` | Yes | Yes; share-alike changes stay under the same licence | Yes, with the credits | "must at least credit all the authors (except for CC0 licensed artwork)" | None | No |

Notes:

- **100Avatars.** Every file is CC0. Polygonal Mind's own README ([polygonalmind/100avatars](https://github.com/polygonalmind/100avatars)) also asks people "not to sell this avatars without any major modification". That is a request, not a licence term. The catalogue repeats it in the credit.
- **VRoid Hub and Sketchfab** set licences per model and have APIs that return them. An adapter for either would filter on those fields and show them before a model is taken. The VRoid Hub terms say the conditions in force on the day of download apply. They also say an approved app shows them under the title "Model Data Conditions of Use". Sketchfab asks apps to show the licence and credit the creator, and to sign the user in with a Sketchfab account.
- **Per-item sources** (OpenGameArt, LPC, Quaternius, DiceBear) are fine to list one item at a time, once that item's licence is read.

## Left out

Each of these has an unclear licence for this use, or terms that do not fit:

- **VRoid Studio sample models** (AvatarSample, Preset A/B/C). The guidelines say pixiv's content "is not CC0". The help page with the samples' own conditions answered 403 behind a Cloudflare check, so their terms were not read.
- **Mixamo.** The Mixamo FAQ on helpx.adobe.com answered 403 every time, and Adobe's general terms do not mention Mixamo.
- **BOOTH.** Each shop sets its own terms. booth.pm/en/terms answered 404 and no English BOOTH terms page was found.
- **Live2D sample models.** The Free Material License forbids redistribution to third parties. It allows commercial use only to individuals and to businesses with sales under ¥10M, and some characters may not be changed at all.

## What the bundled catalogue lists

`catalogue.yaml` holds text and addresses only. Nothing it names is copied into the repository. Each entry has its licence (name, page, date read, and the four permissions), the credit kept with the character once taken, and its address. An entry whose licence is missing or does not answer all four questions is left out when the index is read.

| Entry | Taken how | Why |
|---|---|---|
| Seed-san | `cardea character import --catalogue seed-san`: the picture and the VRM are downloaded from the vrm-specification repository, pinned to a commit, with the model's size and SHA-256 checked | Every permission allowed; credit required and kept |
| 100Avatars | Link to opensourceavatars.com | The model files sit on Arweave behind a redirect, and the thumbnails are GIFs, which the character format does not take |
| Kenney characters | Link to kenney.nl | Packs, not single characters |
| Open Peeps, Humaaans | Link to the maker's site | Mix-and-match kits the operator builds a character from |

The catalogue has no referral addresses: no source above showed a programme Cardea could join. If one is added, it follows PANT-3528. The address carries the disclosure sentence and `sign_up.referrals off` shows the plain address. An entry's place in the list never depends on whether it has a referral. A paid item names who sells it and its price, and Cardea takes no payment (D8).

## Follow-ups

- A gallery screen in the operator UI that calls `character.starters`.
- A VRoid Hub adapter and a Sketchfab adapter that read the per-model licence fields from their APIs.
- A setting for an install's own catalogue index, beside the bundled one.
