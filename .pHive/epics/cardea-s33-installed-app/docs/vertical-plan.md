# Vertical plan
Each slice leaves the product working and is useful by itself. `s33-start-meeting` is done (PANT-3740, PR #717). The tickets are the operator's own (design section 11).

1. **Only real calls** (`s33-real-calls-only`, PANT-3739). It comes first, because the alerts must not fire for tests.
   Gate: a store seeded with every channel kind. The page, Home and Contacts list only real ones; a test talk sends nothing; Clear tests deletes only tests.
2. **Tell me** (`s33-tell-me`, PANT-3737).
   Gate: a fresh install says nothing reaches the operator after its first call. One press on localhost subscribes. There is one push per real call, and the device shows who and why. Each Alerts row's Test arrives. Text message stays off until turned on.
3. **Put through from the page** (`s33-put-through-page`, PANT-3738). It can run beside slices 1 and 2.
   Gate: the page sets targets, who gets through, hours, ring time and the no-answer fallback. An MCP change waits for approval. Try it rings only the confirmed own number on the fake carrier. The live bar offers each target.
4. **Hear the call** (`s33-call-sound`, PANT-3736). It comes after slice 3, because both change the Plivo adapter. Its first step settles whether Plivo can record both sides apart (design 11.1).
   Gate: the fake Plivo line with recording on is answered and announced; the recording starts after the announcement, keeps both sides apart, stops on request and plays; Sinch is unchanged. Then one live call on the real line.
5. **Proof** (`s33-proof`). One real call on the line after slices 1–4.
6. **The icon** (`s33-desktop-app`, PANT-3570). It starts when the operator lifts its hold, and is independent of slices 1–5.
   Gate: tests with an injected open step, then the operator's own double-click.

If the line is down, slices 1–4 are still proved by their tests; only the live checks wait.
