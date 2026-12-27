# Sign-up links

When setup sends someone to make an account with a phone company, server, voice, model or calendar provider, the page it links to comes from one table: `apps/receptionist/src/adapters/sign-up-links.ts` (PANT-3528). Each provider has its plain sign-up page. Once Cardea's makers join a provider's referral programme, that provider can also get a `referral` link.

## What a person sees

A plain link is shown as it is. A referral link always has this sentence beside it, in the terminal and in the browser guide:

> Cardea's makers may earn something if you sign up here. It costs you nothing extra.

The browser's key box links only to the page that shows the key, never to a sign-up page, so a referral link is never shown without that sentence.

## It never decides which provider is suggested

The order of the options, the recommended choice, prices and the model ranking do not read the table. `test/adapters/sign-up-links.test.ts` holds this. It lists every file that imports the table: the guides, the install settings and the loader. It also checks that the option, plan, stack, label, price and ranking code never names a referral or the table.

## An install's own choice

Two install-level settings, set like any other with `cardea settings install set` (or `settings.install.set` over the operator API and MCP):

| Key | Default | What it may be | What it does |
|---|---|---|---|
| `sign_up.referrals` | `on` | `on`, `off` | `off` shows every provider's plain page, never a referral link. |
| `sign_up.links` | none | a JSON object from provider to a public https page, e.g. `{"twilio":"https://..."}`; `{}` clears it | The install's own page for a provider, shown with no disclosure. It wins over both links in the table. |

```bash
cardea settings install set sign_up.referrals off
cardea settings install set sign_up.links '{"vultr":"https://partner.example.com/vultr"}'
cardea settings install set sign_up.links '{}'
```

The provider names are the table's keys: anthropic, bandwidth, calcom, calendly, cartesia, circleback, deepgram, digitalocean, discord, elevenlabs, flayr, heyreach, hetzner, instantly, ionos, openai, ovh, plivo, recall, signalwire, sinch, telnyx, twilio, vultr, xai.

The CLI and setup read the choice each time they start. A running service picks up a change when it restarts. If a stored value can no longer be read, referral links stay off.

## Joining a programme (the operator's step)

No referral link is in the table yet, because no programme has been joined. To add one, join the programme, put the link the programme gives you in the provider's `referral` field, and change the test that holds the table to plain links only. Before joining, check the terms on the provider's own page. The notes below were gathered on 25 December 2026 and have not been checked on every page.

| Provider | What was found | Where to join |
|---|---|---|
| DigitalOcean | Affiliate programme with several plans, including cash ones (through Impact). | https://www.digitalocean.com/affiliates |
| Cal.com | 20% for 12 months; the person signing up gets 20% off. | https://cal.com/affiliate-program (terms: https://cal.com/affiliate-terms) |
| ElevenLabs | Up to 22% for 12 months on most plans (through PartnerStack). Cardea has no ElevenLabs sign-up step yet, so it has no row in the table. | https://elevenlabs.io/affiliates |
| Calendly | 15% or more through PartnerStack, according to third-party sites. Not confirmed on Calendly's own pages. | Not verified: ask Calendly whether a programme is open. |
| Vultr | A referral programme exists; the terms are unclear. | https://www.vultr.com/company/referral-program/ (not verified) |
| Twilio, Telnyx | Partner programmes for contracted partners only. | Through each company's partner team. |
| Plivo, Deepgram, OVHcloud, SignalWire | No programme found. | Ask each company. |
