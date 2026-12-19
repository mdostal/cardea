# New operator acceptance (PANT-2779)

Run the README install block from a clean clone of HEAD as the node user in node:24-slim. Give the interactive setup a separate empty home, marked for the test provider pack. Drive the built CLI through a pseudoterminal, including the recording decision and phone purchase. Probe the configured local model explicitly so the ordinary README example still works offline. Count requests before starting the service to exclude startup warm-ups.

Exercise the public listener with signed carrier calls. Check the whisper bridge, the stored message for an unsuitable offer, and the fallback after no answer. Prove operator takeover by hearing the operator on the relay. Check a protected change before and after a refused pipe and an approved terminal request. Fail on timeouts or missing evidence. Use only disposable credentials and loopback providers.

Run `npm run acceptance:new-operator` or `scripts/verify` after committing. The gate requires Docker or Podman and fails if neither can run the image. Set `CARDEA_NEW_OPERATOR_ENGINE` to a compatible runner for this step alone. The container has 15 minutes to install, build and test; on a loaded machine set `CARDEA_NEW_OPERATOR_TIMEOUT` (a `timeout` duration such as `45m`), and the step names that variable when the limit is reached. The clone comes from the current checkout, including a detached merge candidate. No uncommitted edits are copied.

The temporary home enables the loopback pack. `cardea doctor --probe-model` (operation `doctor.run` with `probe_model: true`) asks the local model for one token with a 30-second deadline. This explicit check fails for a model without local warm-up support. The ordinary doctor command keeps the offline model check for the README example.
