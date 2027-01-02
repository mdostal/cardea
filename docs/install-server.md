# A server of your own

This guide goes from an empty rented server to a receptionist that answers a phone call. Any provider works. You type two commands on the server and one on your own computer; the rest happens on Cardea's page.

What ends up on the server:

- Cardea, as a user of its own that cannot log in, started at boot.
- A web server (Caddy) with automatic certificates in front of the phone company's routes. Nothing else is behind it.
- A firewall that lets in SSH, 80 and 443.
- Your page, on the server's own loopback address only. It is never on the internet.

Joining meetings in a browser window is not part of this install.

## What you need

- A server with **Debian 12 or 13**, 2 cores and 4 GB of memory, 10 GB of free disk, a public IPv4 address, and your SSH key on it. [Sizing](#sizing) has larger ones.
- A domain where you can add one DNS record. Cardea asks for the name when it needs it.
- An account with a phone company Cardea knows, with a number in it. The page links to where each key is found.

If your provider has a firewall of its own in front of the server, open 22, 80 and 443 (TCP) there. Cardea cannot see that one.

## From nothing to an answered call

**On the server**

1. Log in: `ssh root@<the server's address>` (or a user that may use `sudo`).
2. Fetch the installer and run it. It takes a few minutes.

   ```sh
   curl -fsSLO https://github.com/mdostal/cardea/releases/download/v0.1.3/install-server
   sudo bash install-server
   ```

   It ends by printing the next two commands with your server's address filled in. If the address of your server is not on its own network card (some providers translate it), add `--public-ip <address>`.

**On your own computer**

3. Run the tunnel command it printed and leave it running. It looks like this:

   ```sh
   ssh -N -L 18752:127.0.0.1:8752 root@<the server's address>
   ```

4. Back on the server, make a sign-in code: `sudo cardea ui pair`. It is good for a few minutes.
5. Open `http://127.0.0.1:18752/ui/` and type the code.

**On the page**

6. Set up the receptionist: its name, what it is for, the key of the model it thinks with.
7. Open **Phone line**. On a server it first asks for the name callers' phone company will use, for example `calls.example.com`. Type it and approve.
8. The page shows the DNS record to make: type, name and value. Make it where your domain is managed, then press **Check**. It says what it sees until the name points at this server and answers over https. The certificate is fetched by itself.
9. Connect the phone company: paste its keys, then choose the number.
10. Let the receptionist answer people. A new one only listens until you say so.
11. Call the number from another phone.

**Where it runs** shows from then on whether the public address answers.

### On a Raspberry Pi or another arm64 server

Cardea and both installers take arm64 (PANT-4117). A Raspberry Pi 5 needs the 64-bit system: Raspberry Pi OS on Debian 12 or 13, or plain Debian.

- **Tried on 29 December 2026**, in an emulated Debian 13 on arm64: Cardea sets up a receptionist, starts and serves its page. Its compiled parts are built for the 16 KB memory pages a Raspberry Pi 5 uses.
- **Not tried yet**: a real Raspberry Pi, building Cardea there, a phone call, a meeting and the speech models that run on the machine itself.
- **Meetings in a browser window**: `cardea setup chrome` installs Google Chrome for arm64. Each meeting draws a face and needs over a gigabyte of memory.
- **An SD card** wears out and is slow. Use a USB or NVMe disk for the Cardea home where you can, and set up [backups](restore-drill.md) first.
- **At home there is no public address.** Use the [free fixed address](phone.md#a-free-address-that-stays-the-same) instead of a domain; nothing has to be opened in the router.

#### How much a small device carries

`../cardea-ops/scripts/load-test.mjs` finds out on the device itself: how many quiet installs fit, how many calls at once before the first reply gets clearly slower, what a meeting costs beside calls, and what gives way first. It has run on a desktop computer only. **On a Raspberry Pi it is not proven live.**

Run it at night, from the program folder (it has to be built), as the account Cardea runs under:

```sh
node ../cardea-ops/scripts/load-test.mjs --list                                      # the parts, in their order
node ../cardea-ops/scripts/load-test.mjs --live-home <the Cardea home> --only idle,calls-1
node ../cardea-ops/scripts/load-test.mjs --live-home <the Cardea home>               # everything, a quarter of an hour or more
```

`<the Cardea home>` is the home of the install that answers your real calls. The meeting parts use the Chrome that `cardea setup chrome` put into a Cardea home of this account, or one on the `PATH`; name another with `--chrome`. On a machine without one, say `--no-live-home`. Closing the terminal ends the test, so start it inside `tmux` when you want to leave.

**Your real calls come first.**

- The live install is only read. Every 2 seconds the test asks it whether a call or a meeting is going on. If one is, or if there is no clear answer, everything the test started is ended at once.
- It also stops with less than 700 MB of memory available, at 80 °C, and with less than 2 GB free on the disk.
- For the first moment of such a call the machine can still be busy. That is why it belongs in the night.
- The test's programs run at normal priority, or the figures would be too kind. When memory runs out, the system ends them first.
- It makes its own throwaway installs in one folder and deletes them afterwards. After a crash or a power cut the next start clears what was left. A second run at the same time is refused.
- Nobody is called and nothing is paid for: the phone company, the listening, the model and the voice are stand-ins on the same machine.

**Reading the table**

| Column | What it says |
|---|---|
| calls | calls at once; one install takes three, so four calls use two installs and eight use three |
| reply, 95%, worst | from the caller's last word to the first sound of the answer: the middle one, one in twenty, the slowest. 500 ms of it are the stand-ins |
| late | pieces of the caller's sound that came more than 60 ms after the one before |
| silent | silences the caller hears inside an answer |
| busy | the whole processor, all cores together |
| Cardea | memory of the throwaway installs together |
| free | the least memory that was available |
| heat | the hottest moment; `-` when the machine does not say |
| written | everything written to the disk or card that holds the test's folder |
| verdict | `fine`, `slower` or `too much`, with the reasons below the table |

Below it stand how many more idle installs fit, what one meeting takes (memory, and processor in percent of one core), and what gave way first. All limits are in `../cardea-ops/scripts/load/limits.mjs`. The figures go to a JSON file whose path is printed last; it also has the processor time and memory of each group of programs, swap, slowing down from heat, and how busy the disk was.

**What it does not show**

- Whose load it was. When other programs kept the processor more than 20% busy before the test, it says so; run it again when the machine is quiet.
- Real providers answer slower or faster than 500 ms, and the internet connection is not tested.
- A meeting is Chrome with the camera picture and a connection to itself. It is not joined to Google Meet, and Cardea is not talking in it.
- `build-call` compiles a copy of the program over and over; the download of an update is not in it. Since 0.1.1 a release brings its compiled program and an update compiles nothing, so this part shows a program build beside a call, not an update. `backup-call` repeats the backup of a small throwaway install, so a large one writes more. Both parts are judged by the call, not by how busy the processor and disk were.
- To test the disk your homes are on, name a folder there with `--work`.

It ends with 0 when all parts ran, 1 when one went wrong, 2 when it refused to start, 3 when it stopped by itself, and 130 after Ctrl-C.

## Moving an install over

This takes everything at once: receptionists, their names, knowledge, contacts and past conversations, phone numbers and settings.

1. Install the server as above, steps 1 and 2 only.
2. On the computer Cardea runs on now: `cardea where pack --to <folder>`. You confirm it at the terminal. It names the folder it made and stops answering here.
3. Copy that folder to the server: `scp -r <folder> root@<the server's address>:`
4. On the server: `sudo cardea-server unpack <folder>`. You confirm it. The server is now the install that answers.
5. Open the page (steps 3 to 5 above) and paste the keys it lists.
6. If the server has no public address yet, do steps 7 and 8 above. Your numbers then ring the server by themselves.
7. Delete the copied folders. They hold your callers' data, unencrypted.

**Keys never travel.** The packed folder has none in it. **Where it runs** lists by name each key to paste again; it never shows a key. Google is connected again on its page rather than pasted; a browser window that joins meetings signs in again too. A key a machine already had is still there when the install comes back to it.

**Only one copy answers a number.** The copy you packed stops answering and says so on its page, also after a restart. If you change your mind before unpacking anywhere, `cardea where answer` makes it answer again. A copy made another way, by restoring a backup, holds its numbers until you say the same there. Say it on one machine only: two machines cannot see each other, so Cardea cannot stop you from telling both to answer.

**Back again** is the same in the other direction: `sudo cardea-server pack` on the server, copy the folder home, and `cardea where unpack --from <folder>` on your computer. What was there before is set aside, not deleted.

The Cardea that unpacks must be the same version as the one that packed, or newer.

## Over WireGuard instead of a tunnel

WireGuard brings the page to a phone or a laptop with no command to keep running. Make a key pair in the WireGuard app on that device, then give the server the public half:

```sh
sudo bash install-server --wireguard-peer <the device's public key>
```

It prints the configuration for the device and the address the page has there. Open 51820 (UDP) in your provider's firewall if there is one. Talking to the receptionist by voice in the browser still needs the SSH tunnel: browsers give no microphone to a plain http address that is not your own machine.

## Afterwards

- **How is it doing:** `sudo cardea-server status` and `sudo cardea doctor`. Any other command works too, with `sudo cardea` in front.
- **Updates** work as on a computer, from signed releases: `sudo cardea update apply --yes`, or the page ([updates.md](updates.md)). A live call finishes first.
- **The installer, Caddy and Node:** fetch the installer again and run it. It repairs what is missing and leaves a running Cardea alone. From 0.1.3 the program folder no longer holds the installer, so an update does not bring a newer `cardea-server`: fetch `install-server` of the release you run. A `cardea-server` from before 0.1.3 stops with a missing-file message when its install is run again after the update; `status`, `pack`, `unpack` and `uninstall` still work.
- **Backups:** see [deploy.md](deploy.md#7-backup-and-restore).
- **Debian's own updates** are yours: `sudo apt-get update && sudo apt-get upgrade`.

## Taking it off

```sh
sudo cardea-server uninstall                  # keeps the receptionists; installing again picks them up
sudo cardea-server uninstall --delete-data    # deletes them too, after you type "delete"
```

Your phone number keeps pointing at the server until you move the install or let the number go at the phone company. Billing for the server stops only at the provider.

## What is checked

- Node and Caddy are fixed versions, checked against checksums in the installer. Cardea is checked against its release signature. A mismatch installs nothing.
- From outside, only the phone company's routes and one fixed check answer. The page, the API, MCP and health details do not, whatever Host or `X-Forwarded-*` header is sent. Certificates are made for the one name you approved and no other.
- An existing `ufw` or `firewalld` is left alone; the installer then says which ports to open in it.

`node ../cardea-ops/scripts/server-rehearsal.mjs --storage <folder>` repeats all of this in rootless Podman containers: an empty server, a call, a move, a restart, an update, the move back and the uninstall. It needs about 12 GB in that folder, rents nothing, and is not part of `scripts/verify`. It uses a certificate authority and a phone company of its own, so it cannot show a real certificate, a real provider's firewall or a real call.

## Sizing

What one meeting, one phone call and an idle service cost on a machine, how many meetings a machine holds, and what Cardea does when one more would not fit (PANT-2888).

### What a seat costs

A **seat** is one meeting joined in a browser: its own Chrome, with the character drawn on a 1280x720 camera at 15 frames a second and the voice sent over WebRTC. A meeting joined by a hosted bot or by dialling in takes no seat; it runs elsewhere or inside the service.

| What | Memory (median) | Memory (peak) | CPU | Processes | Measured on |
| --- | --- | --- | --- | --- | --- |
| Meet seat (Chrome with the camera) | 1166 MB | 1255 MB | 5% of one core | 12 | macOS, 14 cores, 36 GB; `--headless` proxy; RSS |
| Service, idle (`cardea start`, nothing joined) | 305 MB | 306 MB | 0% | 1 | the same machine; RSS |
| Meet seat (Chrome with the camera) | 515 to 638 MB | | | | Raspberry Pi, Linux |
| Phone call (Plivo) | not measured yet | | | | needs a server with a Plivo number (PANT-2885) |

Read these numbers with their limits:

- **RSS reads high.** On macOS every process counts its shared pages again, and Chrome shares many pages between its processes. On Linux the script sums PSS, which counts a shared page once; expect a lower figure there.
- **Headless is a proxy.** The machine measured has no display session, so Chrome ran with `--headless=new`. A real seat on a server is headful under Xvfb; measure it there and replace the row.
- **A phone call runs inside the service.** It adds to the service's own memory rather than starting a process, so it is measured by sampling the service while a call is up (below). Until then the reserve covers it.

The seat budget follows the Raspberry Pi, not the Mac: the Mac's count adds shared pages once for every process of Chrome, so it is too high. Up to 0.1.0 the budget was 1300 MB, which refused meetings that small machines hold. On a machine where a meeting takes more than 800 MB, measure it and raise the setting (below).

The budget Cardea uses is rounded up from these:

| Budget | MB | Where it comes from |
| --- | --- | --- |
| Seat | 800 | the most measured on a Raspberry Pi (638 MB) and a quarter on top; the install setting `meeting_seat_mb` changes it |
| Idle service | 350 | above the measured idle |
| Reserve | 512 | kept free for the system and for phone calls |

### How many meetings a machine holds

A machine is sized for `floor((total − 350 − 512) / seat)` seats, with memory in MB. In a container the limit of the container is the total when it is below the machine's.

| Memory | Seats at 800 MB |
| --- | --- |
| 2 GB | 1 |
| 4 GB | 4 |
| 8 GB | 9 |
| 16 GB | 19 |
| 32 GB | 39 |

CPU is rarely the limit: a seat used about 5% of one core. Give a server at least two cores so a call and a seat never wait on each other.

### A join that would not fit is held

Before a meeting is joined in a browser, Cardea counts the seats already running and checks two things: the machine is sized for one more, and what is free now holds one more seat with the reserve left over. When either fails, the join is held with a message and nothing is started:

- `The meeting cannot be joined: this machine has memory for 2 meetings in a browser, and 2 are running (a seat needs 800 MB; install setting meeting_seat_mb).`
- `The meeting cannot be joined: 900 MB of memory is free, and a meeting in a browser needs 800 MB with 512 MB left over (install setting meeting_seat_mb).`

A join asked for by hand (`meetings.join` on the CLI, the API or MCP) returns that message as an error. A meeting from an invitation ends as `failed` with the reason `busy`, as it does when `max_concurrent_meetings` is reached. Once a meeting ends, its seat is free again.

`max_concurrent_meetings` is the operator's own limit; the memory check is the machine's. Both apply, and the lower one wins.

### Doctor reports the headroom

`cardea doctor` has a **meeting seats** line:

```
Meeting seats: memory for 19 meetings in a browser, 14 fit now (12288 MB free of 16384 MB; a seat needs 800 MB)
```

It warns when the machine has memory for no meeting in a browser, and notes when it is sized for fewer meetings than `max_concurrent_meetings` allows, since a join past that number is held.

### Changing the seat budget

When your own measurement differs, set the seat budget for the install (256 to 8192 MB):

```sh
cardea settings install set meeting_seat_mb 1100
cardea settings install show
```

### Measuring on your server

`../cardea-ops/scripts/measure-seat.mjs` samples a process tree once a second and prints one JSON line with the median and peak memory and the CPU used. Run it from the checkout after `npm run build`:

```sh
# A seat: Chrome with this build's camera code, over a WebRTC loopback. It reaches no network.
node ../cardea-ops/scripts/measure-seat.mjs meet --seconds 60                 # headful; under Xvfb on a server
node ../cardea-ops/scripts/measure-seat.mjs meet --seconds 60 --headless      # the proxy, on a machine with no display

# The service: once idle, then again while a phone call is up.
node ../cardea-ops/scripts/measure-seat.mjs pid "$(pgrep -f 'cardea start' | head -1)" --seconds 60
```

The phone-call figure is the second `pid` run less the first. Add the rows you measure to the table above.
