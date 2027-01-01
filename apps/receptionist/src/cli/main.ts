#!/usr/bin/env node
// Only node-version.js is imported statically: the Node check must run before any module that may need a newer Node
// (the SQLite driver arrives later), so everything else is loaded with a dynamic import after it passes.
import { checkNodeVersion, MIN_NODE_VERSION } from './node-version.js';

const check = checkNodeVersion(process.versions.node, MIN_NODE_VERSION);
if (!check.ok) {
  process.stderr.write(`${check.message}\n`);
  process.exit(1);
}

// Fast path for `cardea door serve` (PANT-4911): starts the shared-page service without loading the full CLI
// graph (Playwright, LiveKit, model SDKs, SQLite), keeping its memory footprint small.
if (process.argv.length === 4 && process.argv[2] === 'door' && process.argv[3] === 'serve') {
  const { setPrivateUmask } = await import('../home/guards.js');
  const { serveDoor } = await import('../door/serve.js');
  const { formatError } = await import('./output.js');
  setPrivateUmask();
  try {
    const running = await serveDoor({
      env: process.env,
      write: (text) => void process.stdout.write(text),
    });
    const stop = () => void running.close().finally(() => process.exit(0));
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  } catch (error) {
    process.stderr.write(formatError(error instanceof Error ? error.message : String(error)));
    process.exit(1);
  }
} else {
  // The test provider pack (src/testing/pack.ts): off unless CARDEA_TEST_PACK is set, and refused on a home that is
  // not marked as a test home, before anything is created.
  const { loadTestPack } = await import('../testing/pack.js');
  const pack = loadTestPack(process.env, process.argv.slice(2));
  if (!pack.ok) {
    process.stderr.write(`${pack.message}\n`);
    process.exit(2);
  }
  const seams = pack.seams;

  const { setPrivateUmask } = await import('../home/guards.js');
  const { startMcpStdio } = await import('../control/mcp/stdio.js');
  const { cliWiring, cliStartService, cliMcpServices, cliStartMemoryServer, cliOpenVoice, cliOpenTalk, cliOpenTry } =
    await import('./services.js');
  const { operations } = await import('../operations/index.js');
  const { createProgram } = await import('./program.js');
  const { askAtTerminal, createPrompter } = await import('./prompt.js');
  const { restartOnNewProgram, runThisCommandAgain } = await import('./restart.js');
  const { localShell } = await import('../where/host.js');
  const { requestStop, stopOnRequest } = await import('../home/stop-request.js');
  type StartedService = Awaited<ReturnType<typeof start>>;

  // Before anything is created: every file and directory Cardea makes is private.
  setPrivateUmask();

  const voiceEnabled = !pack.on || seams.voice !== undefined;
  const start = cliStartService(process.env, {
    ...seams,
    ...(voiceEnabled
      ? {
          voice: {
            ...seams.voice,
            announce: (slug, link) => process.stdout.write(`Local voice for ${slug} (open once): ${link}\n`),
          },
        }
      : {}),
    loadMeetingSpeech: () => import('../core/meeting-speech.js'),
  });
  const { services, collect } = cliWiring(process.env, seams);

  const program = createProgram({
    registry: operations,
    services,
    collect,
    // `start` owns the process: the service runs until SIGINT or SIGTERM, then closes and exits.
    // A program scripts/install puts in place restarts it once nothing is live (PANT-3605); not with the test pack.
    startService: async (home, opts) => {
      let service: StartedService | undefined;
      let stopWatch: (() => void) | undefined;
      const stop = () => {
        stopWatch?.();
        void (service?.close() ?? Promise.resolve()).finally(() => process.exit(0));
      };
      const restartForUpdate = () =>
        restartOnNewProgram({
          env: process.env,
          platform: process.platform,
          shell: localShell(process.env),
          close: async () => {
            process.off('SIGINT', stop);
            process.off('SIGTERM', stop);
            stopWatch?.();
            await service?.close();
          },
          write: (text) => void process.stdout.write(text),
          exit: (code) => process.exit(code),
          runAgain: runThisCommandAgain,
        });
      service = await start(home, { ...opts, ...(pack.on ? {} : { restartForUpdate }) });
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      // Windows has no SIGTERM: there `cardea stop` leaves a request in the home instead (PANT-3724).
      stopWatch = stopOnRequest(home, { platform: process.platform, pid: process.pid, onStop: stop });
      return service;
    },
    stopService: (home) => requestStop(home, { platform: process.platform }),
    startMcp: async (home, scope) => {
      const mcp = cliMcpServices(home, process.env, seams, (line) => void process.stderr.write(`${line}\n`));
      const result = await startMcpStdio({
        home,
        ops: operations,
        services: mcp.services,
        scope,
        stderr: (text) => void process.stderr.write(text),
      });
      if (!result.ok) return result.exitCode;
      const stop = () => {
        void result
          .close()
          .then(() => mcp.close())
          .finally(() => process.exit(0));
      };
      // A client that goes away closes the pipe; what this process holds open must not keep it alive.
      process.stdin.once('end', stop);
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      return 0;
    },
    startMemoryServer: cliStartMemoryServer,
    ...(voiceEnabled ? { openVoice: cliOpenVoice(process.env, seams) } : {}),
    openTalk: cliOpenTalk(process.env, seams),
    openTry: cliOpenTry(process.env, seams),
    ...(voiceEnabled ? { openTryVoice: cliOpenVoice(process.env, seams, true) } : {}),
    env: process.env,
    isTerminal: process.stdout.isTTY === true && process.stdin.isTTY === true,
    ask: askAtTerminal,
    askSecret: (field) =>
      createPrompter().askSecret({ name: field.name, label: field.label, kind: 'secret', required: field.required }),
    stdout: (text) => void process.stdout.write(text),
    stderr: (text) => void process.stderr.write(text),
    setExitCode: (code) => {
      process.exitCode = code;
    },
  });

  await program.parseAsync(process.argv);
}
