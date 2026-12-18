// PANT-3006: onnxruntime-node's install script downloads optional CUDA 12 binaries from
// api.nuget.org on every install that runs scripts, and a slow network fails verify with ETIMEDOUT
// after the tests have passed. The repository root .npmrc skips that download. The silero voice
// activity detector runs on the CPU, so the binaries that ship inside the package are all it needs.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
// The plugin is a dependency of the receptionist application, so resolve from there.
const fromApp = createRequire(join(repoRoot, 'apps/receptionist/package.json'));

function onnxruntimeDir(): string {
  return dirname(fromApp.resolve('onnxruntime-node/package.json'));
}

describe('onnxruntime-node install skip (PANT-3006)', () => {
  it('the root .npmrc carries onnxruntime-node-install=skip', () => {
    const lines = readFileSync(join(repoRoot, '.npmrc'), 'utf8')
      .split('\n')
      .map((line) => line.trim());
    expect(lines).toContain('onnxruntime-node-install=skip');
    // engine-strict stays: an older Node must still fail `npm ci` at once.
    expect(lines).toContain('engine-strict=true');
  });

  it('npm resolves the setting to skip, and the package install script reads it as "skip"', () => {
    const env = { ...process.env, ONNXRUNTIME_NODE_INSTALL: '', npm_config_onnxruntime_node_install: '' };
    const config = spawnSync('npm', ['config', 'get', 'onnxruntime-node-install'], {
      cwd: repoRoot,
      env,
      encoding: 'utf8',
    });
    expect(config.status).toBe(0);
    expect(config.stdout.trim()).toBe('skip');

    // npm hands a project setting to install scripts as npm_config_<name with underscores>; the
    // package's own parser must turn it into "skip installation" (false).
    const { parseInstallFlag } = fromApp(join(onnxruntimeDir(), 'script/install-utils.js')) as {
      parseInstallFlag: () => unknown;
    };
    const before = { ...process.env };
    try {
      delete process.env.ONNXRUNTIME_NODE_INSTALL;
      process.env.npm_config_onnxruntime_node_install = config.stdout.trim();
      expect(parseInstallFlag()).toBe(false);
    } finally {
      for (const key of ['ONNXRUNTIME_NODE_INSTALL', 'npm_config_onnxruntime_node_install']) {
        if (before[key] === undefined) delete process.env[key];
        else process.env[key] = before[key];
      }
    }
  });

  it('the smoke clone installs from committed files, so it carries the skip, and exports it too', () => {
    const smoke = readFileSync(join(repoRoot, 'scripts/smoke'), 'utf8');
    expect(smoke).toMatch(/^export ONNXRUNTIME_NODE_INSTALL=\$\{ONNXRUNTIME_NODE_INSTALL:-skip\}$/m);
  });

  it('the container build runs npm ci without install scripts, so it never fetches CUDA binaries', () => {
    const dockerfile = readFileSync(join(repoRoot, 'Dockerfile'), 'utf8');
    const installs = dockerfile.split('\n').filter((line) => /^RUN\b.*\bnpm ci\b/.test(line));
    expect(installs.length).toBeGreaterThan(0);
    for (const line of installs) expect(line).toContain('--ignore-scripts');
  });

  it('the CPU binaries ship inside the package, so nothing is needed from the network', () => {
    const dir = onnxruntimeDir();
    expect(existsSync(join(dir, 'bin/napi-v6/linux/x64/libonnxruntime.so.1'))).toBe(true);
    expect(existsSync(join(dir, 'bin/napi-v6/linux/x64/onnxruntime_binding.node'))).toBe(true);
  });

  it("the silero plugin's model loads on the CPU provider and runs one frame", async () => {
    const ort = (await import(fromApp.resolve('onnxruntime-node'))) as typeof import('onnxruntime-node');
    // The package does not export package.json; its entry file sits in the same dist folder as the model.
    const modelPath = join(dirname(fromApp.resolve('@livekit/agents-plugin-silero')), 'silero_vad.onnx');
    expect(existsSync(modelPath)).toBe(true);

    const session = await ort.InferenceSession.create(modelPath, {
      interOpNumThreads: 1,
      intraOpNumThreads: 1,
      executionMode: 'sequential',
      executionProviders: [{ name: 'cpu' }],
    });
    try {
      expect(session.inputNames).toEqual(expect.arrayContaining(['input', 'state', 'sr']));
      const output = await session.run({
        input: new ort.Tensor('float32', new Float32Array(64 + 512), [1, 64 + 512]),
        state: new ort.Tensor('float32', new Float32Array(2 * 1 * 128), [2, 1, 128]),
        sr: new ort.Tensor('int64', BigInt64Array.from([16000n]), []),
      });
      const probability = output.output?.data[0];
      expect(typeof probability).toBe('number');
      expect(probability as number).toBeGreaterThanOrEqual(0);
      expect(probability as number).toBeLessThanOrEqual(1);
    } finally {
      await session.release();
    }
  });
});
