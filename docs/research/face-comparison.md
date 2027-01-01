# Which face to use (PANT-3432)

Keep the picture as the default on phones and shared meeting hosts. Use 2D for a talking character on the Talk page or the camera. Reserve 3D for a device that has passed a replay with its actual model. On this CPU-only host it cost substantially more CPU without improving camera cadence.

## Reproduce

From the repository root on Linux with Node 24.15 or newer and four available logical CPUs numbered 0–3, run

```sh
npm ci --ignore-scripts
npm run build
npx playwright-core install chromium
taskset -c 0-3 node --import tsx ../cardea-ops/scripts/research/face-comparison.mjs > faces.md
```

The script writes Markdown to stdout and individual onset delays, frame counts and fallback counts to stderr. One run on a shared Ryzen 9 5950X host with Chromium 160 headless, GPU disabled and software WebGL. **All characters are test assets** from Doorway, generated PNG layers and the same small VRM bust on both surfaces. Pixel 5 is Playwright mobile emulation on this CPU. Physical phone thermals, battery and GPU performance remain unmeasured.

| Test profile | Test face | CPU cores | RSS MiB | fps | Mouth ms | Bytes | Start ms | Est. cameras | Pair | Art cash |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Talk | picture | 0.069 | 516 | still | — | 2095 | 147 | — | — | $0 |
| Talk | 2d | 0.447 | 519 | 60.1 | 79 (3/3) | 8274 | 239 | — | — | $0 |
| Talk | 3d | 1.591 | 622 | 59.7 | 98 (3/3) | 801023 | 298 | — | — | $0 |
| Pixel 5 emulated | picture | 0.067 | 501 | still | — | 2095 | 154 | — | — | $0 |
| Pixel 5 emulated | 2d | 0.482 | 511 | 59.9 | 91 (3/3) | 7834 | 276 | — | — | $0 |
| Pixel 5 emulated | 3d | 3.299 | 655 | 54.1 | 115 (3/3) | 801023 | 310 | — | — | $0 |
| Camera | picture | 0.146 | 458 | 14.9 | — | 3221 | 63 | 13 | 2/2 | $0 |
| Camera | 2d | 0.266 | 461 | 14.8 | 125 (3/3) | 15583 | 127 | 11 | 2/2 | $0 |
| Camera | 3d | 1.175 | 584 | 14.9 | 340 (3/3) | 26171 | 178 | 2 | below target | $0 |

## Reading the numbers

- The recorded turns are the three spoken questions in `scripts/live/questions`, replayed in order as assistant speech with half-second gaps. This is a fixed speech workload without a live model or caller. Talk signs into the built UI on a local test service and streams 16 kHz PCM. The meeting runs the production camera and WAV player at 24 kHz on a locally intercepted page. No Google call is placed.
- CPU is Chromium process CPU seconds per elapsed second during replay. RSS is the larger sum of Linux resident memory at the start and end, including shared pages counted per process. Each solo row starts a fresh browser. Service, carrier and model costs are excluded.
- Talk fps counts animation ticks with a visible face. The picture has no animation loop. Camera fps counts video frames on the receiving tile at 1280×720 with a target of 15. Start measures from the Talk click to a visible image or drawn canvas, or from meeting navigation to video playback and a moving draw when applicable. It excludes launching Chromium and pairing.
- Mouth shows the median signed delay from the first scheduled sample above 1.5% amplitude to mouth opening, with detections out of three. Negative means the mouth led the sound. Talk observes the mouth layer or red VRM mouth pixels. The camera observes layer selection or a successful draw with the bust’s only mouth morph (`aa`) above 1%. These probes add overhead and exclude speaker, display and network delay. A missing vowel can delay this single-shape bust. A still has no mouth measurement.
- Bytes count decoded image, model and lazy face renderer script responses through Talk playback, counting decoded network chunks as they arrive. Camera bytes count the serialized character configuration including base64 data and packed model, transferred locally. Neither includes the common app or video traffic.
- Pair checks two concurrent camera pages in one browser. Both must sustain at least 14 fps with no recorded fallback and show mouth movement for animated faces. Estimated cameras per 4-core, 8 GiB host use separate browsers and 25% reserve, rounded down from `0.75 × min(4 / CPU, 8192 / RSS)`. A dash means inapplicable or below target. This projects the camera component alone. Measure sustained full calls with encoding, transport and speech services before setting a host limit.

## Inputs for the wrapper

One paired 3D camera fell back twice despite the tile staying near 15 fps. An earlier run sustained both, so treat the two-camera projection as optimistic. Plan for one 3D camera here until longer load tests establish a safe limit.

One hour of 2D camera time added 0.120 core-hours and 3 MiB over picture in this sample. 3D added 1.029 core-hours and 126 MiB. For usage-based infrastructure, multiply incremental core-hours and GiB-hours by the host rates. For a dedicated machine divide hourly host cost by verified concurrent calls at expected occupancy. Use one method to avoid counting compute twice. Talk rendering runs on the client. Budget about 0.79 MB extra per cold desktop 3D load over 2D before compression.

Art cash is the incremental purchase cost of generating these fixtures locally with existing code. It excludes engineering time. No maker quote or real character was supplied. Add the maker fee and rigging and QA hours at the applicable rates, divided by expected lifetime use, before pricing a production character. Repeat with commissioned assets and a physical phone before committing to capacity or price.
