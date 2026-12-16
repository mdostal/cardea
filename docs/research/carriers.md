# US phone carriers: cost and fit

Date: 2026-12-15. All prices in USD, pay-as-you-go list prices, before taxes and regulatory fees.

This study compares US phone carriers for Cardea, an open-source AI phone receptionist. Cardea answers inbound calls on a local US number. It streams call audio to its own speech pipeline over a WebSocket media stream or over SIP. Sometimes it forwards or transfers a call to a human. The study supports decisions D40 and D71: independent carriers first, Plivo is the first adapter, and Twilio stays as an adapter. It picks the next adapter after Plivo.

## How the cost column is computed

Scenario: two local numbers, 200 inbound minutes on each, so 400 inbound minutes a month.

Formula: **2 × (local number $/mo) + 400 × (inbound $/min + audio leg $/min)**

- "Audio leg" is the carrier's WebSocket stream fee, or its SIP leg fee when that is how audio reaches us. It is 0 when the carrier includes it.
- Not included: taxes, regulatory surcharges, E911, setup fees, outbound minutes, transfer fees, and the cost of our own server.
- For SIP-only carriers the figure covers the carrier only. We would also run our own SIP-to-WebSocket bridge (for example the voice runtime's SIP support).

## Summary table

| Carrier | Ownership | Local $/mo | Toll-free $/mo | Inbound $/min (US local) | Outbound $/min (US local) | Audio (stream / SIP) | API purchase | Voice verification | 2 numbers × 200 min/mo |
|---|---|---|---|---|---|---|---|---|---|
| **Plivo** | Independent, private, VC-backed | 0.50 | 1.00 | 0.0055 (SIP trunk: 0.0028) | 0.0115 (SIP trunk: from 0.0046) | Both. Bidirectional stream, included | Yes | Work email, phone check, 2FA, risk review | **$3.20** (SIP trunk: $2.12) |
| **SignalWire** | Independent, private | 0.50 | 0.80 | 0.0066 | 0.0080 | Both. Bidirectional stream 0.003/min; SIP 0.003/min | Yes | Card and $5 funding to leave trial; vetting for A/B attestation | **$4.84** |
| **Telnyx** | Independent, private | 1.00 | 1.00 | 0.002 + 0.0032 SIP fee | 0.002 + 0.005 SIP fee | Both. Bidirectional stream 0.0035/min | Yes | Paid tier: mobile, card, 2FA, service address, fraud review. Verified tier adds KYC | **$5.48** (SIP only: $3.28) |
| **voip.ms** | Private, Canada | not confirmed (reported 0.85–1.10) | not confirmed | not confirmed (reported 0.009) | not confirmed (reported from 0.005) | SIP only | Not confirmed | May ask for ID or business papers (not confirmed) | ~$5.30–$5.80 (unconfirmed) |
| **Flowroute** | Owned by BCM One | 1.00 | not published | 0.005 | 0.00833 | SIP only | Yes | Not published | **$4.00** |
| **Commio** | Independent, private (thinQ + teli, renamed) | 0.25–0.90 by tier | 0.99 | 0.005 | 0.007 | SIP only | Yes | Not published | **$2.50–$3.80** |
| **DIDWW** | Private, Ireland-based licensed operator | 1.20 (+1.20 setup) | from 5.00 | 0.010 | 0.004 | SIP only | Yes | Per number group; ID and address only where flagged | **$6.40** (+$2.40 setup) |
| **Sinch** | Public group; owns Inteliquent | not published (0.80 in an example) | not published | not published (0.008 in an example) | from 0.01 | Both. Bidirectional stream (v2 API); SIP | Yes | Upgraded account; region rules looked up per order | ~$4.80 (example rates only) |
| **Bandwidth** | Public company, no parent | not published | not published | 0.0055 | 0.0100 | Both. Bidirectional stream 0.004/min | Yes (Numbers API) | Self-serve trial; card after credits | $3.80 + 2 number fees (not published) |
| **Twilio** (reference) | Public company | 1.15 | 2.15 | 0.0085 | 0.0140 | Both. Bidirectional stream 0.0044/min; SIP 0.004/min | Yes | Upgrade with payment; trial is restricted | **$7.46** |

Earlier figures checked: Plivo $3.20, SignalWire $4.84, Telnyx $5.48 and Twilio $7.46 all hold with today's pages. One correction: Telnyx toll-free is now listed at $1.00/mo, not $2.00.

## Carrier notes

### Plivo

- Local $0.50/mo, toll-free $1.00/mo. Inbound $0.0055/min local, $0.0180/min toll-free. Outbound $0.0115/min. Rates are marked "as of May 2026".
- Audio streaming is listed as "Included". The `<Stream>` element has a `bidirectional` option. Formats: linear PCM at 8, 16 or 24 kHz, or mu-law at 8 kHz.
- SIP trunking (Zentrunk) is cheaper: inbound $0.0028/min, outbound from $0.0046/min, billed in 6-second steps.
- Numbers can be searched and bought by API. Buying needs main-account credentials.
- Sign-up needs a work email (no free-mail), phone check and 2FA. Accounts can be held after a risk review.
- Trial accounts must use verified "sandbox" numbers. No automated notice to callers is documented.
- STIR/SHAKEN: calls from a Plivo number rented by the same account get A. Verified non-Plivo caller IDs get B. Others get C. Forwarded calls are not documented.
- Ownership: private, founded 2011, HQ Austin, Texas. Backed by venture investors. Says it has been profitable since 2015.

### SignalWire

- Local $0.50/mo, toll-free $0.80/mo. Inbound $0.0066/min, outbound $0.0080/min.
- Audio stream and SIP are each $0.003/min on top. Bidirectional audio needs `<Connect><Stream>`; `<Start><Stream>` is one-way. Formats: PCMU 8 kHz, L16 16 or 24 kHz.
- Its cXML is close to Twilio's TwiML. A SignalWire adapter could share much of the Twilio adapter.
- Other fees: SIP REFER $0.10, E911 $0.75/mo, port-in free.
- Numbers can be searched and bought by REST API.
- Trial: calls only to and from purchased or verified numbers. Leave trial by adding a card and $5 of credit. No caller notice is documented.
- STIR/SHAKEN: outbound calls get **C by default**. A or B needs a vetting process through support. Forwarded calls are not documented. A C-signed forward to the operator's own phone may be labelled as spam.
- Ownership: private. Raised about $45M from venture and strategic investors. Founded by the engineers who built FreeSWITCH.

### Telnyx

- Local $1.00/mo, toll-free $1.00/mo (volume tiers go lower). Voice API $0.002/min each way, plus the SIP fee: inbound from $0.0032/min, outbound from $0.005/min.
- Media streaming over WebSocket $0.0035/min. Bidirectional RTP mode supports PCMU, PCMA, G722, Opus (8/16 kHz), AMR-WB and L16 16 kHz. This is the widest codec choice in the study.
- Transfers cost **$0.10 per call transfer** on top of minutes.
- Numbers can be bought by API (`/number_orders`).
- Account tiers: Paid needs a verified mobile number, card payment, 2FA, a service address and a passed fraud review. Verified adds KYC. Free-mail accounts created from 22 Sep 2025 cannot order +1 toll-free numbers.
- **Automated notice (verified):** on Trial and Paid tiers, machine-generated voice is prefixed with "This is an automated call generated on the Telnyx platform", followed by an abuse-report address. It applies to dial, transfer, speak, playback and gather actions, and TeXML `Play` and `Say`. The Verified tier lists no such limit. Whether audio we stream back over the WebSocket gets the notice is not documented. Plan on reaching the Verified tier (KYC).
- STIR/SHAKEN: owned numbers get A, others B. Forwarded calls keep the original caller's PASSporT and add a DIV PASSporT at A. This is the clearest forwarding behaviour in the study. A SIP REFER transfer gets B.
- Ownership: its site names no parent company. It runs its own private fiber between points of presence.

### voip.ms

- **Prices not confirmed.** Every voip.ms page refused automated access (HTTP 403, bot check). Search extracts of voip.ms pages report: per-minute DIDs from $0.85 or $1.10/mo, inbound $0.009/min, outbound from $0.005/min. The two monthly figures disagree.
- Audio: SIP only. No WebSocket streaming.
- API number purchase: reported, not confirmed.
- Verification: a search extract of its wiki says new accounts may be asked for business papers, government ID, a tax ID or a use description, checked by a third-party ID service. Not confirmed.
- Ownership: private, Montreal area, Canada. A 2025 management buyout with institutional backers was reported. Not confirmed.
- Retail-focused. A poor fit for an automated adapter until its pages and API can be checked by hand.

### Flowroute

- Local $1.00 per number (the page does not say "per month"; read as monthly). Inbound from $0.005/min, outbound from $0.00833/min.
- Toll-free monthly fee not published. Toll-free inbound from $0.00975/min plus $0.0053 per call.
- E911 $1.39/mo per number. An unprovisioned 911 call costs $95.
- Audio: SIP only. Inbound routes are host, URI, SIP registration, or forward to a number. No WebSocket.
- Numbers can be searched and bought by API.
- Verification: not published on the pages opened.
- STIR/SHAKEN: numbers bought from Flowroute get A. Other numbers get B. Anonymous or invalid caller IDs get C. Attestation on incoming calls is passed through unchanged.
- Ownership: BCM One bought Flowroute's assets from Intrado in March 2022. Not independent.

### Commio

- Local $0.25, $0.40 or $0.90/mo by number tier. Toll-free $0.99/mo.
- Inbound $0.005/min (6-second billing). Outbound $0.007/min (12/6 billing). Toll-free inbound $0.008/min.
- Audio: SIP only. Its pages show routing numbers to SIP endpoints and to other platforms (bring your own carrier). No WebSocket streaming.
- Numbers can be searched, bought and ported by API.
- Verification and STIR/SHAKEN: not published on the pages opened. API docs need a browser.
- Ownership: thinQ bought the assets of Commio LLC in Feb 2021, then bought teli and renamed itself Commio. Private. No parent named.

### DIDWW

- US local DID "DID+0": $1.20/mo plus $1.20 setup, inbound $0.010/min. "DID+2" with 2 channels: $5.00/mo, no per-minute charge.
- Toll-free from $5.00/mo, inbound $0.029/min. Outbound $0.004/min over SIP.
- The price list is very long. Only part of the US rows was read. Rates vary by prefix.
- Audio: SIP trunks only on the pages opened. No WebSocket.
- Numbers can be ordered by API. Each number group says whether registration (ID, address, proofs) is needed. US rules were not shown.
- STIR/SHAKEN: the level is set "according to its policy". Requirements for A are not published.
- Ownership: holds its own licences and number ranges. Its site names no parent company. Private, Dublin-based (search results).

### Sinch

- **US prices not published.** The pricing page shows $0.00 until a country is picked in the browser. A FAQ example uses $0.80/mo plus $0.80 setup for a number, $0.008/min inbound and $0.01/min outbound. The study uses those for the estimate only.
- Streams (Voice API v2) send audio both ways as PCM frames over a WebSocket. Marked Public Preview. If the WebSocket drops, the call ends.
- Elastic SIP trunking is available in the US and Canada.
- Numbers can be ordered by API with an upgraded account. Region rules are looked up per order. US rules not stated.
- STIR/SHAKEN and caller notices: not published on the pages opened.
- Ownership: a public Swedish group. It completed buying Inteliquent, a large US voice carrier, on 9 Dec 2021. Not independent.

### Bandwidth

- Inbound $0.0055/min, outbound $0.0100/min. Stream $0.0035/min one-way, $0.004/min bidirectional.
- Number prices are not published ("available on request").
- `<StartStream mode="bidirectional">` sends PCMU 8 kHz. You can send back PCMU or PCM at 8, 16 or 24 kHz.
- A Numbers API exists for buying and managing numbers.
- A self-serve trial ("Build") needs no card. It gives a US number and credits for 30 days. Trial calls only reach your verified mobile, capped at 30 minutes. No voice notice is documented.
- STIR/SHAKEN: providers can sign with their own certificate through hosted signing. Traffic Bandwidth signs as an intermediate gets C. A for direct customers was not confirmed on the pages opened.
- Ownership: a public company with no parent. Its investor page refused automated access.

### Twilio (reference)

- Local $1.15/mo, toll-free $2.15/mo. Inbound $0.0085/min, outbound $0.0140/min.
- Media Streams $0.0044/min. SIP $0.004/min, plus $0.10 per REFER.
- Numbers can be bought by API.
- Trial: calls only with verified numbers, 10-minute cap, and `<Stream>` and `<Dial><Number>` are blocked. A Twilio help article (seen in search, page refused access) says trial calls play a short trial message before your TwiML. Upgrading removes the trial limits.
- STIR/SHAKEN: forwarding with the inbound `CallToken` keeps the caller's PASSporT and adds a DIV PASSporT. With no inbound PASSporT, Twilio signs C with DIV.
- Ownership: a public company. The highest cost in the study.

## Existing numbers: caller ID and port-in (s11-one-phone)

When the receptionist connects a fit caller to the operator's phone, the operator should see the caller's number. Both carriers Cardea has a channel for do this when the outbound leg names no caller ID, so the dial to the operator is sent without a `callerId` on either carrier:

| Carrier | Caller's number kept on the connected leg | Port-in to the account |
|---|---|---|
| Twilio | Yes: `<Dial>` without `callerId` presents the inbound caller's number | Port-in API exists (beta); Cardea does not call it yet |
| Plivo | Yes: `<Dial>` without `callerId` presents the inbound caller's number | No public port-in API: console Port-In request (US and Canada) or a support ticket elsewhere; Cardea shows these steps and checks completion by the account owning the number |

Both rows come from the carriers' documentation, not a live call; the live forwarding run (S11.16) is the check. Where a carrier or the operator's phone network rewrites the number, the whisper still names the caller.

## Recommendation

**Next adapter after Plivo: SignalWire.** It is independent and costs $4.84 for the scenario, the second-lowest of the streaming carriers with published prices. It has bidirectional WebSocket streaming and API number purchase. No caller notice is documented. Its cXML is close to Twilio's, so the adapter can reuse much of the Twilio adapter. Caveat: outbound and forwarded calls are signed C until SignalWire vets the account. Ask for vetting before turning on forwarding.

**Runner-up: Telnyx.** It is independent, has the widest codec choice, and has the clearest forwarding attestation. It costs $5.48 with streaming, or $3.28 over plain SIP. Two catches: Paid accounts prefix an automated-call notice on machine voice, and each call transfer costs $0.10. Use it only after the account reaches the Verified tier (KYC).

Not next: Bandwidth and Sinch do not publish number prices. Sinch also belongs to a large group. Flowroute belongs to BCM One. Commio, Flowroute, DIDWW and voip.ms are SIP only. Commio is the cheapest raw carrier ($2.50–$3.80) and a good later choice for a SIP-path adapter, once Cardea's voice runtime handles SIP.

**One shared number or two.** The number fee is small: $0.50–$1.15 a month. Minutes cost the same either way. A shared number saves one fee. It needs a short menu or caller-based routing to reach the right receptionist. At about 10 seconds a call, that menu costs about $0.001 per call on Plivo and about $0.002 on Twilio. So a shared number only wins below roughly 500 calls a month, and only when the receptionists may share a public number. Keep two numbers when each receptionist needs its own identity (D10) or is published in a different place. The saving is under $1.15 a month.

## Sources

All opened 2026-12-15. Pages that refused access are marked.

Plivo
- https://www.plivo.com/pricing/voice/ (opened 2026-12-15; HTTP 404)
- https://www.plivo.com/voice/pricing/us/ (opened 2026-12-15)
- https://www.plivo.com/sip-trunking/pricing/ (opened 2026-12-15)
- https://www.plivo.com/docs/voice/xml/the-stream-element (opened 2026-12-15; HTTP 404)
- https://www.plivo.com/docs/voice/xml/audio-streaming (opened 2026-12-15)
- https://www.plivo.com/docs/numbers/api/phone-number (opened 2026-12-15)
- https://plivo.com/docs/faq/account/account-management (opened 2026-12-15)
- https://www.plivo.com/docs/voice/concepts/account-limits (opened 2026-12-15)
- https://www.plivo.com/docs/voice/concepts/terminology (opened 2026-12-15)
- https://www.plivo.com/docs/voice/concepts/stir-shaken (opened 2026-12-15)
- https://old-support.plivo.com/hc/en-us/articles/7682849994393-What-is-KYC (opened 2026-12-15; HTTP 403)
- https://www.plivo.com/about/ (opened 2026-12-15)

SignalWire
- https://signalwire.com/pricing/voice (opened 2026-12-15)
- https://developer.signalwire.com/compatibility-api/cxml/voice/stream/ (opened 2026-12-15; redirected)
- https://signalwire.com/docs/compatibility-api/cxml/reference/voice/stream (opened 2026-12-15)
- https://signalwire.com/docs/apis/rest/phone-numbers/purchase-phone-number (opened 2026-12-15)
- https://signalwire.com/docs/platform/trial-mode (opened 2026-12-15)
- https://signalwire.com/docs/platform/voice/stir-shaken (opened 2026-12-15)
- https://signalwire.com/company (opened 2026-12-15)

Telnyx
- https://telnyx.com/pricing/call-control (opened 2026-12-15)
- https://telnyx.com/pricing/numbers (opened 2026-12-15)
- https://telnyx.com/pricing/elastic-sip (opened 2026-12-15)
- https://developers.telnyx.com/docs/voice/programmable-voice/media-streaming (opened 2026-12-15)
- https://developers.telnyx.com/api/numbers/create-number-order (opened 2026-12-15)
- https://developers.telnyx.com/docs/account-setup/levels-and-capabilities (opened 2026-12-15)
- https://developers.telnyx.com/docs/account-setup/levels-and-capabilities/pretrial (opened 2026-12-15)
- https://developers.telnyx.com/docs/account-setup/levels-and-capabilities/trial (opened 2026-12-15)
- https://developers.telnyx.com/docs/account-setup/levels-and-capabilities/paid (opened 2026-12-15)
- https://developers.telnyx.com/docs/account-setup/levels-and-capabilities/verified (opened 2026-12-15)
- https://developers.telnyx.com/docs/account-setup/account-upgrade (opened 2026-12-15)
- https://developers.telnyx.com/docs/account-setup/using-trial-account (opened 2026-12-15)
- https://support.telnyx.com/en/articles/10715715-phone-number-ordering-restrictions (opened 2026-12-15)
- https://developers.telnyx.com/docs/voice/stir-shaken/attestation-behavior (opened 2026-12-15)
- https://telnyx.com/about (opened 2026-12-15)

voip.ms
- https://voip.ms/pricing (opened 2026-12-15; HTTP 403, bot check)
- https://voip.ms/residential/pricing (opened 2026-12-15; HTTP 403, bot check)
- https://wiki.voip.ms/article/Service_Cost (opened 2026-12-15; HTTP 403, bot check)
- https://www100.voip.ms/our-company (opened 2026-12-15; HTTP 403)

Flowroute
- https://www.flowroute.com/ (opened 2026-12-15)
- https://www.flowroute.com/pricing/ (opened 2026-12-15)
- https://developer.flowroute.com/api/numbers/v2.0/ (opened 2026-12-15)
- https://developer.flowroute.com/docs/set-up-inbound-routes-for-phone-number/ (opened 2026-12-15)
- https://support.bcmone.com/flowroute-support/docs/stirshaken-methodology-with-flowroute (opened 2026-12-15)
- https://flowroute.com/blog/press-type/bcm-one-acquires-the-assets-of-flowroute/ (opened 2026-12-15)
- https://www.globenewswire.com/news-release/2022/3/9/2400309/0/en/BCM-One-Acquires-the-Assets-of-Flowroute-From-Intrado-Corporation.html (opened 2026-12-15; HTTP 403)

Commio
- https://www.commio.com/ (opened 2026-12-15)
- https://www.commio.com/pricing/ (opened 2026-12-15)
- https://www.commio.com/products/inbound-voice/did-origination/ (opened 2026-12-15)
- https://www.commio.com/blog/buy-port-in-did-phone-numbers/ (opened 2026-12-15)
- https://apidocs.thinq.com/ (opened 2026-12-15; needs a browser, no text)
- https://www.prnewswire.com/news-releases/thinq-announces-strategic-acquisition-of-commio-301219140.html (opened 2026-12-15)

DIDWW
- https://www.didww.com/pricing (opened 2026-12-15; partly read)
- https://www.didww.com/about-us (opened 2026-12-15)
- https://doc.didww.com/regulations.html (opened 2026-12-15; redirect stub)
- https://doc.didww.com/api3/examples/buy-dids-with-verification.html (opened 2026-12-15)
- https://doc.didww.com/voice/outbound-trunks/stir-shaken-outbound.html (opened 2026-12-15)

Sinch
- https://sinch.com/pricing/voice/ (opened 2026-12-15)
- https://sinch.com/voice/pricing/ (opened 2026-12-15)
- https://developers.sinch.com/docs/voice-2.0/api-reference/stream (opened 2026-12-15)
- https://developers.sinch.com/docs/numbers/getting-started (opened 2026-12-15)
- https://sinch.com/news/sinch-completes-acquisition-inteliquent/ (opened 2026-12-15)

Bandwidth
- https://www.bandwidth.com/pricing/ (opened 2026-12-15)
- https://dev.bandwidth.com/docs/voice/bxml/startStream/ (opened 2026-12-15; HTTP 404)
- https://dev.bandwidth.com/docs/voice/programmable-voice/bxml/startStream/ (opened 2026-12-15)
- https://dev.bandwidth.com/docs/voice/programmable-voice/build-free-trial/ (opened 2026-12-15)
- https://dev.bandwidth.com/docs/numbers/ (opened 2026-12-15)
- https://www.bandwidth.com/support/en/articles/12823017-stir-shaken-hosted-signing-service (opened 2026-12-15)
- https://www.bandwidth.com/support/en/articles/12823010-what-is-stir-shaken-and-how-does-it-stop-robocalling (opened 2026-12-15)
- https://www.bandwidth.com/company/ (opened 2026-12-15)
- https://investors.bandwidth.com/ (opened 2026-12-15; HTTP 403)

Twilio
- https://www.twilio.com/en-us/voice/pricing/us (opened 2026-12-15)
- https://www.twilio.com/docs/phone-numbers/api/incomingphonenumber-resource (opened 2026-12-15)
- https://www.twilio.com/docs/usage/trials (opened 2026-12-15)
- https://www.twilio.com/docs/usage/trials/try-out-voice (opened 2026-12-15)
- https://www.twilio.com/docs/voice/trusted-calling-with-shakenstir (opened 2026-12-15)
- https://support.twilio.com/hc/en-us/articles/360036052753 (opened 2026-12-15; HTTP 403)
- https://www.twilio.com/en-us/company (opened 2026-12-15)
- https://investors.twilio.com/ (opened 2026-12-15; HTTP 403)

Facts taken from search results only (page not opened or refused): voip.ms prices, verification and ownership; the Twilio trial message; DIDWW being private and Dublin-based. Treat these as unconfirmed.
