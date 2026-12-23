# Sizing a server

What one meeting, one phone call and an idle service cost on a machine, how many meetings a machine holds, and what Cardea does when one more would not fit (PANT-2888).

## What a seat costs

A **seat** is one meeting joined in a browser: its own Chrome, with the character drawn on a 1280x720 camera at 15 frames a second and the voice sent over WebRTC. A meeting joined by a hosted bot or by dialling in takes no seat; it runs elsewhere or inside the service.

| What | Memory (median) | Memory (peak) | CPU | Processes | Measured on |
| --- | --- | --- | --- | --- | --- |
| Meet seat (Chrome with the camera) | 1166 MB | 1255 MB | 5% of one core | 12 | macOS, 14 cores, 36 GB; `--headless` proxy; RSS |
| Service, idle (`cardea start`, nothing joined) | 305 MB | 306 MB | 0% | 1 | the same machine; RSS |
| Phone call (Plivo) | not measured yet | | | | needs a server with a Plivo number (PANT-2885) |

Read these numbers with their limits:

- **RSS reads high.** On macOS every process counts its shared pages again, and Chrome shares many pages between its processes. On Linux the script sums PSS, which counts a shared page once; expect a lower figure there.
- **Headless is a proxy.** The machine measured has no display session, so Chrome ran with `--headless=new`. A real seat on a server is headful under Xvfb; measure it there and replace the row.
- **A phone call runs inside the service.** It adds to the service's own memory rather than starting a process, so it is measured by sampling the service while a call is up (below). Until then the reserve covers it.

The budget Cardea uses is rounded up from these:

| Budget | MB | Where it comes from |
| --- | --- | --- |
| Seat | 1300 | above the measured peak; the install setting `meeting_seat_mb` changes it |
| Idle service | 350 | above the measured idle |
| Reserve | 512 | kept free for the system and for phone calls |

## How many meetings a machine holds

A machine is sized for `floor((total − 350 − 512) / seat)` seats, with memory in MB. In a container the limit of the container is the total when it is below the machine's.

| Memory | Seats at 1300 MB |
| --- | --- |
| 2 GB | 0 (phone calls only) |
| 4 GB | 2 |
| 8 GB | 5 |
| 16 GB | 11 |
| 32 GB | 24 |

CPU is rarely the limit: a seat used about 5% of one core. Give a server at least two cores so a call and a seat never wait on each other.

## A join that would not fit is held

Before a meeting is joined in a browser, Cardea counts the seats already running and checks two things: the machine is sized for one more, and what is free now holds one more seat with the reserve left over. When either fails, the join is held with a message and nothing is started:

- `The meeting cannot be joined: this machine has memory for 2 meetings in a browser, and 2 are running (a seat needs 1300 MB; install setting meeting_seat_mb).`
- `The meeting cannot be joined: 900 MB of memory is free, and a meeting in a browser needs 1300 MB with 512 MB left over (install setting meeting_seat_mb).`

A join asked for by hand (`meetings.join` on the CLI, the API or MCP) returns that message as an error. A meeting from an invitation ends as `failed` with the reason `busy`, as it does when `max_concurrent_meetings` is reached. Once a meeting ends, its seat is free again.

`max_concurrent_meetings` is the operator's own limit; the memory check is the machine's. Both apply, and the lower one wins.

## Doctor reports the headroom

`cardea doctor` has a **meeting seats** line:

```
Meeting seats: memory for 11 meetings in a browser, 9 fit now (12288 MB free of 16384 MB; a seat needs 1300 MB)
```

It warns when the machine has memory for no meeting in a browser, and notes when it is sized for fewer meetings than `max_concurrent_meetings` allows, since a join past that number is held.

## Changing the seat budget

When your own measurement differs, set the seat budget for the install (256 to 8192 MB):

```sh
cardea settings install set meeting_seat_mb 1100
cardea settings install show
```

## Measuring on your server

`scripts/measure-seat.mjs` samples a process tree once a second and prints one JSON line with the median and peak memory and the CPU used. Run it from the checkout after `npm run build`:

```sh
# A seat: Chrome with this build's camera code, over a WebRTC loopback. It reaches no network.
node scripts/measure-seat.mjs meet --seconds 60                 # headful; under Xvfb on a server
node scripts/measure-seat.mjs meet --seconds 60 --headless      # the proxy, on a machine with no display

# The service: once idle, then again while a phone call is up.
node scripts/measure-seat.mjs pid "$(pgrep -f 'cardea start' | head -1)" --seconds 60
```

The phone-call figure is the second `pid` run less the first. Add the rows you measure to the table above.
