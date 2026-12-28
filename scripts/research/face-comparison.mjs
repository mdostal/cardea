// Linux, Chromium. See docs/research/face-comparison.md.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, play, replay, service } from './face-replay.mjs';

function observe({ face, meeting }) {
  const now = () => performance.now();
  const p = {
    draws: 0,
    delays: [],
    finish() {
      this.delays.push(this.delay);
      this.onset = undefined;
      this.delay = undefined;
      this.armed = false;
    },
  };
  window.probe = p;
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...args) {
    if (p.armed && p.onset === undefined && this.buffer) {
      const at = this.context.currentTime;
      const i = this.buffer.getChannelData(0).findIndex((x) => Math.abs(x) > 0.015);
      if (i >= 0) p.onset = now() + 1000 * (Math.max(0, (args[0] ?? 0) - at) + i / this.buffer.sampleRate);
    }
    return start.apply(this, args);
  };
  const frame = (open) => {
    p.draws++;
    if (open && p.onset !== undefined && p.delay === undefined) p.delay = now() - p.onset;
  };
  if (meeting) {
    // Wait for the page kit to be installed, before the benchmark loads the model.
    window.addEventListener('DOMContentLoaded', () => {
      const kit = window.cardeaLiveFaceKit;
      const layer = kit.layeredFace;
      kit.layeredFace = (...args) => {
        const result = layer(...args);
        if (face === '2d') frame(Boolean(result.mouth && result.mouth !== 'X'));
        return result;
      };
      const make = kit.createFaceRenderer;
      kit.createFaceRenderer = (...args) => {
        const renderer = make(...args);
        const draw = renderer.draw.bind(renderer);
        renderer.draw = (pose) => {
          const ok = draw(pose);
          if (ok) frame(pose.weights.aa > 0.01);
          return ok;
        };
        return renderer;
      };
    });
    return;
  }
  if (face === '2d') {
    const tick = () => {
      const head = document.querySelector('.layered-face');
      if (head) frame(Boolean(head.dataset.mouth && head.dataset.mouth !== 'X'));
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  if (face === '3d') {
    // Read the red VRM mouth only until it opens. Sample before WebGL discards the frame.
    const scratch = document.createElement('canvas');
    scratch.width = 96;
    scratch.height = 96;
    const ctx = scratch.getContext('2d', { willReadFrequently: true });
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) =>
      raf((t) => {
        callback(t);
        if (t === p.last) return;
        const canvas = document.querySelector('canvas.live-face[data-drawn=true]');
        if (!canvas) return;
        p.last = t;
        let red = false;
        if (p.onset !== undefined && p.delay === undefined) {
          ctx.clearRect(0, 0, 96, 96);
          ctx.drawImage(canvas, 0, 0, 96, 96);
          const { data } = ctx.getImageData(0, 0, 96, 96);
          for (let i = 0; i < data.length; i += 4)
            if (data[i] > 200 && data[i + 1] < 60 && data[i + 2] < 60) {
              red = true;
              break;
            }
        }
        frame(red);
      });
  }
}

async function snapshot(cdp) {
  const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
  let rss = 0;
  const cpu = new Map();
  for (const { id, cpuTime } of processInfo) {
    cpu.set(id, cpuTime);
    const status = readFileSync(`/proc/${id}/status`, 'utf8');
    rss += Number(/VmRSS:\s+(\d+)/.exec(status)[1]) / 1024;
  }
  return { cpu, rss };
}

// Exercise concurrent camera tracks separately so their load never enters the solo timings.
async function pair(browser, app, face) {
  const pages = await Promise.all([browser.newPage(), browser.newPage()]);
  for (const page of pages) {
    page.setDefaultTimeout(15000);
    await page.addInitScript(observe, { face, meeting: true });
    await replay(page, app, true, face);
  }
  const results = await Promise.allSettled(
    pages.map(async (page) => {
      const sample = () =>
        page.evaluate(() => ({
          t: performance.now(),
          frames: document.querySelector('video').getVideoPlaybackQuality().totalVideoFrames,
          fallbacks: window.cardeaCamera.liveFace()?.fallbacks ?? 0,
          delays: window.probe.delays,
        }));
      const before = await sample();
      await play(page, app, true);
      const after = await sample();
      const fps = (1000 * (after.frames - before.frames)) / (after.t - before.t);
      console.error('paired', face, fps, after.fallbacks);
      return fps >= 14 && !after.fallbacks && (face === 'picture' || after.delays.some(Number.isFinite));
    }),
  );
  for (const r of results) if (r.status === 'rejected') throw r.reason;
  return results.every((r) => r.value) ? '2/2' : 'below target';
}

async function measure(app, profile, face) {
  const meeting = profile === 'Camera';
  const { browser, page } = await launch(profile.startsWith('Pixel'), app);
  try {
    await page.addInitScript(observe, { face, meeting });
    const { startup, download } = await replay(page, app, meeting, face);
    const cdp = await browser.newBrowserCDPSession();
    const before = await snapshot(cdp);
    const read = () =>
      page.evaluate(() => {
        const tile = document.querySelector('video');
        return {
          frames: tile ? tile.getVideoPlaybackQuality().totalVideoFrames : window.probe.draws,
          delays: window.probe.delays,
          draws: window.probe.draws,
          mode: document.querySelector('.character-panel')?.dataset.face,
          fallbacks: window.cardeaCamera?.liveFace()?.fallbacks ?? 0,
        };
      });
    const first = await read();
    const start = performance.now();
    await play(page, app, meeting);
    const last = await read();
    const seconds = (performance.now() - start) / 1000;
    const after = await snapshot(cdp);
    const bytes = await download();
    let cpu = 0;
    for (const [id, time] of after.cpu) cpu += time - (before.cpu.get(id) ?? 0);
    const cores = cpu / seconds;
    const rss = Math.max(before.rss, after.rss);
    const fps = (last.frames - first.frames) / seconds;
    assert(cores > 0 && rss > 0 && bytes > 0);
    const moving = face !== 'picture';
    const fallback = meeting ? last.fallbacks > 0 : last.mode !== face;
    const delays = last.delays.filter(Number.isFinite).sort((a, b) => a - b);
    console.error(profile, face, { fps, ...last });
    if (moving && !fallback) assert(delays.length && last.draws > first.draws, 'no mouth detected');
    if (meeting) assert(fps > 0);
    const density = meeting && !fallback && fps >= 14 ? Math.floor(0.75 * Math.min(4 / cores, 8192 / rss)) : '—';
    await page.close();
    const concurrent = meeting ? await pair(browser, app, face) : '—';
    console.log(
      '|',
      [
        profile,
        face + (fallback ? ' → fallback' : ''),
        cores.toFixed(3),
        Math.round(rss),
        moving || meeting ? fps.toFixed(1) : 'still',
        delays.length ? `${Math.round(delays[Math.floor(delays.length / 2)])} (${delays.length}/3)` : '—',
        bytes,
        Math.round(startup),
        density,
        concurrent,
        '$0',
      ].join(' | '),
      '|',
    );
  } finally {
    await browser.close();
  }
}

const root = mkdtempSync(join(tmpdir(), 'face-comparison-'));
process.env.CARDEA_HOME = root;
try {
  const app = await service();
  try {
    console.log(
      '| Test profile | Test face | CPU cores | RSS MiB | fps | Mouth ms | Bytes | Start ms | Est. cameras | Pair | Art cash |',
    );
    console.log('|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
    for (const profile of ['Talk', 'Pixel 5 emulated', 'Camera']) {
      for (const face of ['picture', '2d', '3d']) await measure(app, profile, face);
    }
  } finally {
    await app.phone.close();
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
