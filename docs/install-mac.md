# Install Cardea on a Mac by double-click

`Install Cardea.app` is a small window around the same install as the lines in the README (the `install` file of that release). It comes in `Install-Cardea-<version>.zip` on each release page and installs exactly that version. No Terminal window opens.

## What a person does

1. Download `Install-Cardea-<version>.zip` from the release page and double-click it. `Install Cardea` appears next to it, in Downloads.
2. Open **Install Cardea**. The window says what it will do, that it takes about 5 to 10 minutes and about 2 GB of disk, that it asks for no password and that it buys nothing. Nothing happens until you press **Install**; **Quit** leaves the Mac as it was.
3. While it runs, the window shows the step it is at (downloading Node, downloading Cardea, checking the signature, building, starting), the time so far and the last line of the install. **Stop** or closing the window cancels the download or build. Wait for **Try again** before restarting. If Cardea has already started replacing the old version, it finishes the update safely.
4. At the end Cardea runs in the background and the setup opens in your browser, already signed in. You can close the window; Cardea keeps running.

If Cardea is already on the Mac, the app updates it: your receptionists, keys and messages are kept, and Cardea restarts on the new version once no call is live.

### The first open of an unsigned app

A release built without Apple's signature makes macOS stop the first open with "Install Cardea cannot be opened" (or "could not verify"). Then:

1. Press **Done** (or **OK**).
2. Open **System Settings**, then **Privacy & Security**, and scroll down to the line about Install Cardea.
3. Press **Open Anyway**, and confirm with your Mac password or Touch ID. This lets this one app open; nothing else changes.
4. Open **Install Cardea** again and press **Open**.

A signed release opens with one question from macOS ("downloaded from the internet, are you sure?"); press **Open**.

## When something goes wrong

The window says in plain words what to do and offers **Try again**, **Open the log** and **Quit**. The log is `$HOME/Library/Logs/Cardea/install.log` (in Finder: your home folder, Library, Logs, Cardea).

| What happened | What the window says |
| --- | --- |
| Less than about 2 GB free, or the disk filled up | Free some space, then Try again |
| No internet, or a download failed | Check that the Mac is online, then Try again |
| A download did not match its signature or checksum | It was not installed; Try again, or another network |
| The version is not published | Try again later, or download the newest Install Cardea |
| Cardea installed but did not start or the page did not open | Try again; the log says more |

Nothing half-installed answers: the install builds the new version in its own folder and puts it in place only after the build passed, and a Cardea already running keeps running on its old version until then.

## How it works

- The app carries the `install` of its own release and runs `install --release <its version> --window`. `--window` (macOS, with the background service) prepares the Cardea home, starts the service and runs `cardea setup browser --open`, which opens the signed-in setup page without printing a pairing code. After an update it opens the page as well.
- macOS runs a downloaded app from a read-only copy, so the app copies the install to a new temporary folder and runs it from there.
- The parts: `Contents/MacOS/Install Cardea` starts the window (`window.js`, AppleScript's JavaScript with the Cocoa bridge); `Contents/Resources/run-install` does the work and writes its progress to a status file the window reads twice a second, so the window never waits on the install. The sources are in `../cardea-ops/packaging/mac/`.

## Building the app

```sh
../cardea-ops/scripts/mac-app <version> --out <folder> [--from <release-files folder>]
```

It builds the app from plain files on any system with bash and Node and writes `<folder>/Install-Cardea-<version>.zip`. `../cardea-ops/scripts/release-files` runs it with `--from`, so the app carries the install taken from the signed release archive. The version given, the program's `package.json` and the app (its `Info.plist` and `Resources/version`) are always the same; a different `package.json` fails the command.

Without a signing certificate (or off a Mac), the app is built all the same and the command ends with `NOT SIGNED`.

### Signing on the build Mac

Once, on the Mac that builds releases:

1. Put a **Developer ID Application** certificate in that Mac's login keychain (from the Apple Developer account, with Xcode or Keychain Access).
2. Store the credentials for Apple's check in the keychain: `xcrun notarytool store-credentials cardea-notary` and answer its questions.

Then `../cardea-ops/scripts/mac-app` (and `../cardea-ops/scripts/release-files`) signs the app with that certificate, sends it to Apple's check (notarization), waits for the answer, staples it and checks the result with Gatekeeper. Choose another certificate with `--sign "<name>"` or `CARDEA_MAC_SIGN_IDENTITY`, and another profile with `--notary-profile <name>` or `CARDEA_NOTARY_PROFILE`. Only these names are passed; the certificate and the password never leave the keychain, and nothing secret goes into the repository or a log. With a certificate, a missing profile, a rejection by Apple or a staple that does not validate fails the command, and no zip is written.
