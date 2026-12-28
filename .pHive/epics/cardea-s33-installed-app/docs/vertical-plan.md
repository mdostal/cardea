# Vertical plan
Each slice leaves the product working and is useful by itself. `s33-start-meeting` is done (PANT-3740, PR #717).

1. **Only real calls.** `s33-real-calls-only`. Nothing else depends on it except the alerts, which must not fire for tests. Gate: a seeded store with every channel kind; the page lists only real ones; a test talk sends nothing.
2. **Tell me.** `s33-tell-me`. Gate: a fresh install shows the banner; one press on localhost subscribes; one push per real call; the test alert arrives.
3. **Put through from the page.** `s33-put-through-page`. Can run beside slices 1 and 2. Gate: the card sets three targets; an MCP change waits for approval; the live bar offers each.
4. **Hear the call.** `s33-call-sound`. After slice 3, because both change the Plivo adapter. Gate: the fake Plivo stream with recording on is answered, announced and written as a stereo file that plays; Sinch unchanged.
5. **Proof.** `s33-proof`. One real call on the line after slices 1–4.
6. **The icon.** `s33-desktop-app` (PANT-3570). Starts when the operator lifts its hold; independent of slices 1–5. Gate: tests with an injected open step; the operator's own double-click.

If the line is down, slices 1–4 are still proved by their tests; only slice 5 waits.
