// LiveKit's SIP service beside the local voice pair (PANT-3025). livekit-sip takes the company's SIP and RTP
// on the bridge's ports and joins each call to the server as a participant; the two talk over the Redis the
// operator runs. Cardea starts the bridge only when the settings name its binary; otherwise the operator runs
// it with the same configuration (docs/adapters.md). Its configuration goes in `SIP_CONFIG_BODY`, as the
// livekit-sip README documents, so no key is on its command line.
import { type ChildProcess, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { signalTree, TREE_SPAWN, type TreeHost, type TreeSignal } from '../../../process/tree.js';
import type { SipBridgeSettings } from './descriptor.js';

const STOP_GRACE_MS = 5_000;

/** The livekit-sip configuration for a bridge to the local server. */
export function sipBridgeConfigBody(
  bridge: SipBridgeSettings,
  server: { wsUrl: string; apiKey: string; apiSecret: string },
): string {
  return [
    `api_key: ${server.apiKey}`,
    `api_secret: ${server.apiSecret}`,
    `ws_url: ${server.wsUrl}`,
    'redis:',
    `  address: ${bridge.redisAddress}`,
    `sip_port: ${bridge.sipPort}`,
    `rtp_port: ${bridge.rtpPortStart}-${bridge.rtpPortEnd}`,
  ].join('\n');
}

/** The server's own Redis block: the server and the bridge must share one. */
export function serverRedisConfig(bridge: SipBridgeSettings): string {
  return ['redis:', `  address: ${bridge.redisAddress}`].join('\n');
}

export interface SipBridgeProcess {
  /** Resolves with how the bridge ended, on its own or after `stop`. */
  readonly ended: Promise<string>;
  stop(): Promise<void>;
}

/** `tree` is how the bridge's tree is stopped; tests inject the platform. */
export function startSipBridge(
  binary: string,
  configBody: string,
  log?: (line: string) => void,
  tree?: TreeHost,
): SipBridgeProcess {
  const child: ChildProcess = spawn(binary, [], {
    env: {
      ...(process.env.PATH === undefined ? {} : { PATH: process.env.PATH }),
      SIP_CONFIG_BODY: configBody,
    },
    ...TREE_SPAWN,
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const ended = new Promise<string>((resolve) => {
    child.once('exit', (code, signal) =>
      resolve(signal === null ? `livekit-sip exited with code ${code}` : `livekit-sip was ended by ${signal}`),
    );
    child.once('error', (error) => resolve(`livekit-sip could not be started (${error.message})`));
  });
  for (const stream of [child.stdout, child.stderr]) {
    if (stream !== null && log) createInterface({ input: stream }).on('line', log);
  }
  // The whole tree the detached bridge leads: its process group, or taskkill /T on Windows.
  const signalGroup = (signal: TreeSignal): void => {
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
    signalTree(child.pid, signal, tree);
  };
  return {
    ended,
    async stop() {
      signalGroup('SIGTERM');
      let timer: NodeJS.Timeout | undefined;
      const gone = await Promise.race([
        ended.then(() => true),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), STOP_GRACE_MS);
        }),
      ]);
      clearTimeout(timer);
      if (!gone) {
        signalGroup('SIGKILL');
        await ended;
      }
    },
  };
}
