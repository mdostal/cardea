# Sign in to Meet on a server

Configure the browser joiner first. Install Google Chrome Stable and Xvfb or headless gamescope on the server. Close any meeting or browser using this receptionist’s Chrome profile.

1. Open the operator UI through HTTPS or a localhost SSH tunnel. Sign in and select the receptionist.
2. In Settings, find **Sign in to Google Meet**. At an interactive terminal on the server, run the displayed command, replacing SLUG with the receptionist’s name.

   `cardea ui pair --approve-joiner-sign-in SLUG`

3. Enter the one-use approval code within five minutes and choose **Open sign-in view**. This grants control of that receptionist’s Google login. Keep the code private. A new approval invalidates an unused one.
4. Click in the image to type. Use Tab, Enter and Page Down as needed. Complete Google’s second step, including any prompt on your phone. Hardware keys attached to the operator’s computer are not forwarded.
5. Press Escape to leave keyboard control. Close the view when finished. Leaving Google Accounts also ends the view. Verify the account separately before joining.

The operator listener accepts only the signed-in UI session that opened the view. One view runs at a time for up to ten minutes. A disconnected viewer times out after 15 seconds. The server keeps the browser profile for meetings. Frames and keystrokes bypass operation history and are not saved by Cardea. Disable body capture and response caching on any intervening proxy.

For a scripted two-step challenge with a disposable profile and intercepted Google page, set `CARDEA_CAST_TEST_CHROME` to a Chromium executable and run `npx vitest run --maxWorkers=1 sign-in-view.test.ts` with Xvfb installed. This does not test a live account.
