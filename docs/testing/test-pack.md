# The test provider pack

The test provider pack lets a test run the built `cardea` program the way an operator runs it, with every provider replaced by a fake on this machine. A test sets a home up with `cardea init --answers`, runs `cardea start` in its own process, and places a scripted call through a fake carrier. The test in `apps/receptionist/test/e2e/test-pack-start.test.ts` does this.

Use it only with a dedicated test home.

## The switch

There is one switch: the environment variable `CARDEA_TEST_PACK`, set to the path of a pack file. Without it the pack code does nothing.

`cardea` refuses the switch, with exit code 2, before opening the install or writing to the home:

- when `CARDEA_HOME` is not set (the home must come from `CARDEA_HOME`, never from the default place);
- when the command has `--home` (set `CARDEA_HOME` instead);
- when the home directory has no file named `cardea-test-home` in it. An operator's home never has this marker, so the switch cannot point a real install at fakes;
- when the pack file cannot be read or fails the checks below.

## The pack file

The pack file is JSON:

```json
{
  "v": 1,
  "carrier": "http://127.0.0.1:41000",
  "publicUrl": "https://cardea.example.com",
  "hosts": {
    "api.cal.com": "http://127.0.0.1:41001",
    "api.calendly.com": "http://127.0.0.1:41002",
    "www.googleapis.com": "http://127.0.0.1:41003",
    "oauth2.googleapis.com": "http://127.0.0.1:41003",
    "api.openai.com": "http://127.0.0.1:41004"
  }
}
```

| Key | What it replaces |
|---|---|
| `carrier` | The phone carrier. Every Twilio request goes to `<carrier>/twilio` as JSON (`method`, `uri`, `params`, `data`) and the fake answers `{ "statusCode", "body" }`. |
| `publicUrl` | The fixed free address. The public address is this one (https, no path or trailing slash), and no Tailscale client is looked for or started. |
| `voicePort` | First signalling port for the scripted LiveKit worker in `test/support/pack-voice.mjs`. The voice test supplies the fake server through the wizard and sends the page’s room to the worker over loopback. |
| `hosts` | Each named provider host (model, speech, Cal.com, Calendly, Google, Plivo). A request to it goes to the loopback address given, with the same path and query. A provider WebSocket to it (Deepgram's listening socket) goes there too, over `ws`. |

Every address in `carrier` and `hosts` must be plain `http` on this machine (`127.0.0.1`, `localhost` or `::1`). With the pack on, `cardea` refuses any other connection off this machine, so a test cannot reach the network by mistake.

A model on this machine needs no host entry. Give the wizard `llm.openai-compatible` with a loopback `baseUrl` instead.

## The fakes

`apps/receptionist/test/support/pack-servers.ts` has the loopback servers a test points the pack at:

- `fakeCarrierServer`: the fake carrier's REST side. Its `twilio` field records every request, such as the number bought and the voice address set at start. The call side is `FakeCarrier` over `loopbackTransport`, aimed at the public listener (`CARDEA_PUBLIC_PORT`).
- `stubModelServer`: an OpenAI-compatible chat completions endpoint. `script(decisions)` queues its answers. `asked` records every request.
- `fetchFakeServer`: serves an existing in-process fake (`fakeCalcom`, `fakeCalendly`, `fakeGoogle`, `fakeSpeech`) on loopback under its real host name.
- For Google, map both the calendar and OAuth hosts to the origin of `google.server.httpUrl` after `const google = await fakeGoogle()`. The same server handles token refresh and calendar reads.

## Booking acceptance (PANT-2798)

Run `npm run acceptance:daily-use` after building. Set `CARDEA_UI_E2E_CHROMIUM` to a Chromium executable if Playwright has no default browser installed. For Cal.com and Calendly, start with an empty marked home and scripted setup. Select an account event and time zone, call through the fake carrier, confirm an email and check the same held request in the CLI, operator API, MCP and bookings screen. Expect one operator notice, no write before approval and one provider booking after repeated approval. Exercise paid event refusal before creation and doctor during a slot outage.

Keep provider data out of diagnostics, validate the selection again on apply, and leave Google provisioning, meeting callers and one-use link delivery outside this story.

## Repeat callers (PANT-2792)

After a build, run `npm run acceptance:callers`. The check places separate calls through the numbers bound by
`cardea start`. The model must derive its answer from the current request so a scripted success cannot hide
missing recall. Check the spoken answer on a reworded question, repeat it at another receptionist with sharing
off and on, and repeat it in a fresh home. For unvouched calls, check the stored private memory as well as
the next attested reply. Ordinary call history is separate from private caller memory.

## Scripted test caller (PANT-2793)

Use the test carrier for repeat calls. Keep attestation on the signed phone channel and use a fixed
fictional caller with a fresh call ID each time. A terminal label is only a claim. The acceptance check
must run the command twice against one marked test install and hear a detail available only on the card.

Run `npm run acceptance:callers` for a self-contained demonstration. To use your own running pack,
work from the built checkout with the same `CARDEA_HOME`, `CARDEA_TEST_PACK` and `CARDEA_PUBLIC_PORT`
as the test service. Use its fixture signing token and set `VOICE_URL` to the fake carrier's
`twilio.voiceUrl(number)` for the destination. Replace the example number with that fixture number.

```sh
npm run -s test-caller -- "$VOICE_URL" +14155550100 "Please name my collection Cobalt Finch."
# Wait for the first call's card update to finish.
npm run -s test-caller -- "$VOICE_URL" +14155550100 "Which collection is on my card?"
```

Each invocation sends one line over loopback, prints the spoken reply as JSON and hangs up.
The acceptance model answers the second call with `{"reply":"Cobalt Finch"}` only when the
current prompt contains the rendered project line. Other test models can phrase the answer differently.
