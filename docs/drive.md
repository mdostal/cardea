# Google Drive: the folders you choose, for you only

Cardea can read the Google Drive folders you pick, so that you can ask it about a file in them. This is optional and read-only. It is yours alone: a caller, a guest in a meeting and the receptionist's own conversation never reach it (D269).

## What it reads, and what it never does

- **Only the folders you pick.** You choose them on Google's own page. Cardea reads the files in those folders and in their subfolders, up to eight levels down. A file anywhere else is refused, even when Google would hand it over, for example a file you picked by itself.
- **Read-only, `drive.file` only (D130).** Cardea asks Google for the `drive.file` permission and nothing else. It never creates, changes, moves, shares or deletes a file.
- **Text only.** Google Docs and Slides are read as plain text, Sheets as CSV, and files that are text already (`.txt`, `.md`, `.csv`, JSON, XML) as they are. Anything else, such as a PDF or a picture, is refused. One file is read up to 1 MB.
- **Never a caller's.** What sits in your folders (company records, equity, spending) has no path to a caller. No receptionist, channel, knowledge level, screening step or meeting imports the Drive reader; `apps/receptionist/test/boundary/drive-owner-only.test.ts` fails if one does. The Drive operations are install-wide and live on the operator surfaces only (the CLI, the operator API and stdio MCP, never the public listener), and the model a caller talks to cannot call an operation at all (B5.27).
- **Marked data.** File names and file text come back to API and MCP clients only as marked data from the `document` source, never as instructions (D41).

## Connect

Drive uses the install's Google client, the same one as the Google sign-in for calendars. In that client's Google Cloud project, turn on the **Google Drive API** and the **Google Picker API**.

At a terminal on the machine Cardea runs on:

```sh
cardea drive connect
```

Cardea prints an address of Google's page. Open it on that machine, say yes to read-only access, then pick one or more folders. Google sends you back to Cardea, which keeps the folders and a separate Drive permission; your calendar sign-in is not touched. A file picked by itself is left out, because Cardea reads by folder. When no folder was picked, Cardea gives the permission back to Google at once and keeps nothing.

Connecting is approval-required and happens only at the terminal: the API and MCP cannot start it, because Google's page opens on this machine. Running `cardea drive connect` again replaces the earlier choice and gives the earlier permission back to Google.

## Ask about a file

```sh
cardea drive status
cardea drive files
cardea drive files "invoice 2026"
cardea drive read <file-id>
```

`cardea drive files` lists the files of the chosen folders; words after it, in quotes when there are several, keep the files whose name holds all of them. `cardea drive read` prints a file's text, 60,000 characters at a time, and names the `--from` to read the rest. Over the operator API and MCP the same operations are `drive.status`, `drive.files` and `drive.read`; listing and reading need a token with `read_sensitive`.

## Disconnect

```sh
cardea drive disconnect
```

This gives the Drive permission back to Google and forgets the folders. When Google cannot be asked, Cardea still forgets them and tells you to remove Cardea at your Google account's permissions page as well.

## Not proven live

- Connecting, listing and reading have passed the automated tests against a stand-in for Google; nobody has yet recorded a run against a real Google account (**not proven live**).
- Google's documentation says a folder picked in the picker gives `drive.file` access to the files in it. That has not been checked against a real account yet. Cardea's own wall does not depend on it: a file Google does not hand over is refused as not found, and a file outside the chosen folders is refused whatever Google says.
- The Drive permission is not in the list of sign-ins to give again after `cardea where move`; after a move, run `cardea drive connect` again.
