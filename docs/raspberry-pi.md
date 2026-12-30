# A Raspberry Pi that sets itself up

This guide makes a memory card that turns a Raspberry Pi into a Cardea machine. You put the card in, plug in a network cable and power, and wait. Nobody types on the Raspberry Pi, and it needs no screen.

Every card gets the same system and the same kit. Only one small file differs per device, so a second card is a copy of the first with another file.

## What you need

- A **Raspberry Pi 5** (4 GB of memory or more) with its own power supply and a network cable. Other arm64 models of the 64-bit system should work and were not tried.
- A card of 16 GB or more. A USB or NVMe disk lasts longer and is faster.
- An SSH key pair on your computer. `ssh-keygen -t ed25519` makes one.
- For reaching it from anywhere: a [Tailscale](https://tailscale.com) account, free for personal use. On your own network it works without.

## 1. Make the kit, once

On a Linux or Mac computer with this repository and Node 24:

```sh
scripts/pi-kit --out <empty folder> --from <cardea-x.y.z.tar.gz>
```

`--from` is a release archive with its `.sig` beside it; the signature is checked. The folder then holds:

- `user-data`: read by the system at each start. It only starts the kit.
- `cardea-kit`: Cardea built for the Raspberry Pi, Node, Tailscale, restic and the packages for automatic security updates. Each was checked against its published checksum. The first start needs no download for them.

Nothing in it is secret.

## 2. Make a card

1. Write **Raspberry Pi OS Lite (64-bit)** to the card with Raspberry Pi Imager. Answer **no** when it asks about customising the system: the kit does that.
2. Open the card's small partition, `bootfs`, and run this with the folder it is mounted at:

   ```sh
   scripts/pi-card --kit <kit folder> --boot <bootfs> --name cardea-pi --user operator \
     --ssh-key <your key>.pub --tailscale-key -
   ```

   It copies the kit, writes the device's own file, `cardea-device.conf`, and reads everything back. With `-` it asks for the Tailscale key without showing it; a file name works too, and without the option the device stays on your own network. For the key, open Tailscale's admin page, **Settings**, **Keys**, **Generate auth key**, not reusable.
3. For a time zone add `--time-zone Europe/Berlin`. For Wi-Fi, in a place without a cable, add the lines from `cardea-kit/cardea-device.conf.example` to `cardea-device.conf` on the card.
4. Eject the card properly, put it in the Raspberry Pi, plug in the cable, then the power.

**Without the command**, on Windows for example: copy `user-data` and the folder `cardea-kit` onto `bootfs`, replacing the `user-data` that is there. Then copy `cardea-kit/cardea-device.conf.example` to `bootfs` as `cardea-device.conf` and fill it in.

## 3. Wait, then open the page

The device needs roughly ten minutes. It appears on your Tailscale network under its name. From your own computer:

```sh
ssh -N -L 18752:127.0.0.1:8752 operator@cardea-pi
```

In a second window make a sign-in code with `ssh operator@cardea-pi sudo cardea ui pair`, open `http://127.0.0.1:18752/ui/` and type it. From here the page takes over, as on any computer.

**If it does not appear**, take the power off, put the card in a computer and open `cardea-result.txt` on `bootfs`. It says in plain words which step is done, which failed and what to do.

## What it does at the first start

| Step | What happens |
| --- | --- |
| The files | Each file of the kit is checked. A damaged copy installs nothing. |
| The device file | Read as settings, never run as commands. |
| Name, time zone | From the device file. |
| Login | One user with your key. No password works, and nobody logs in as root. |
| Packages | Security updates of the system and of Tailscale come in by themselves each day. |
| Cardea | Installed as a user of its own that cannot log in, started at each start, and again when it stops. Only ssh and your own Tailscale network are let in. |
| Tailscale | Joined with the one-time key. |

At the end the device file is overwritten and removed. A memory card can keep old copies of what was written, so use a one-time key, which is worthless afterwards.

**A power cut** at any point does no harm: at the next start it goes on where it was. **Without a network** Cardea is installed all the same, and the device waits to join Tailscale. The result file on the card says what is missing: no network link (check the cable), no address from the router, no internet, or the time.

**A device that is already running** can take the kit too, so that it ends up like a new one. Put `cardea-kit` and a `cardea-device.conf` on its boot partition (`/boot/firmware`) and run `sudo bash /boot/firmware/cardea-kit/first-boot hand-over`. It keeps the login and the Tailscale membership that are there, adds what is missing, and does not restart, replace or change a Cardea that is there already, however it came there. `/boot/firmware/cardea-result.txt` says what was done.

**To change the name, the login key or the Tailscale network later**, put a new `cardea-device.conf` on the card and start the device again. Cardea and what it knows stay, also when the kit on the card is older than the Cardea that runs.

## Afterwards

- **Restarts for a new system kernel** are yours to choose, so that no call is cut off: `sudo reboot`, now and then.
- **Backups.** Every night at 03:00 Cardea keeps a copy on the card itself, which does not help when the card fails. Send it elsewhere from your computer: `ssh -t operator@cardea-pi sudo cardea storage connect --repository gs:<bucket>:/<path>`. You type the backup password and the key there, which is why the device file has no place for them. More in [restore-drill.md](restore-drill.md).
- **Calls** reach a computer at home over the [free fixed address](phone.md#a-free-address-that-stays-the-same); nothing has to be opened in the router.
- **Cardea's own updates** work as elsewhere ([updates.md](updates.md)). They are built on the device and need the network.
- **Joining Google Meet** needs a hidden display and Chrome's libraries, which the kit does not bring. Install them once, then follow [Google Meet in Chrome](meetings.md):

  ```bash
  sudo apt-get install -y --no-install-recommends xvfb fonts-liberation libasound2t64 libatk-bridge2.0-0t64 \
    libatk1.0-0t64 libatspi2.0-0t64 libcairo2 libcups2t64 libgbm1 libgtk-3-0t64 libnspr4 libnss3 libpango-1.0-0 \
    libvulkan1 libxcomposite1 libxdamage1 libxfixes3 libxkbcommon0 libxrandr2
  ```

## What was tried, and what only a real one can show

Tried on 29 December 2026 with the unchanged image of 24 December 2026 and its own kernel, in a full emulation of a 64-bit Raspberry Pi: a first start without a network, whose power was cut while it waited; a second one, still without a network and cut again; then a third with the network, which finished by itself, joined and answered on its page; and one more start afterwards, with everything running. The emulator needed 11 minutes for the first start; it is much slower than the device.

Only a real Raspberry Pi 5 can show: that its own start-up code reads this card, its network port, Wi-Fi, how long the first start takes, heat and power, how the card holds up, and a real call. Joining was tried against a control server of the test's own, not against Tailscale itself.

A kit made with `--without-local-speech` leaves out LiveKit's speech parts that run on the device (94 MB). Phone calls do not use them.
