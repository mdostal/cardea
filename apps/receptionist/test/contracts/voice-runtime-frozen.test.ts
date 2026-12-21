// PANT-2920: the voice runtime contract is frozen. Carrier speech and LiveKit are built against it, and a
// speech-to-speech runtime (Gemini Live, proposed D82) is written against it and against the engine's
// realtime governor. What is frozen is what a runtime is written against: the types below, as they are
// declared. To change one, run this file with `-u` and say in the pull request what every runtime has to
// do about it.
import { readFileSync } from 'node:fs';
import { REALTIME_FUNCTION_NAMES } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const contract = (file: string) => read(`../../src/contracts/${file}`);
const engine = (file: string) => read(`../../../../packages/conversation/src/${file}`);

/** One exported type as it is written, without its comments. */
function declared(source: string, name: string): string {
  const code = source.replace(/\/\*\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const at = code.search(new RegExp(`^export (?:interface|type) ${name}\\b`, 'm'));
  if (at === -1) throw new Error(`the contract no longer exports ${name}`);
  const rest = code.slice(at);
  const end = rest.slice(1).search(/^(?:export|import|const|function) /m);
  return (end === -1 ? rest : rest.slice(0, end + 1)).replace(/\n\s*\n/g, '\n').trim();
}

const RUNTIME = ['RuntimeCapabilities', 'RuntimeEvent', 'VoiceRuntimeAdapter'];
const GOVERNOR = [
  'RealtimeCostMapping',
  'RealtimeUsage',
  'RealtimeInput',
  'RealtimeVerdict',
  'RealtimeFunctionCall',
  'RealtimeResultCode',
  'RealtimeFunctionResult',
  'RealtimeGovernor',
];

describe('the voice runtime contract (PANT-2920)', () => {
  it('voice runtime contract is frozen', async () => {
    const runtime = contract('voice-runtime.ts');
    const governor = engine('realtime/types.ts');
    const types = [
      ...RUNTIME.map((name) => declared(runtime, name)),
      ...GOVERNOR.map((name) => declared(governor, name)),
      `REALTIME_FUNCTION_NAMES = ${JSON.stringify(REALTIME_FUNCTION_NAMES)}`,
    ];
    await expect(`${types.join('\n\n')}\n`).toMatchFileSnapshot('./frozen/voice-runtime.txt');
  });

  it('a live conversation reaches the governor, and a speech-to-speech runtime says so', () => {
    expect(declared(contract('channel.ts'), 'LiveConversation')).toMatch(/readonly realtime\?: RealtimeGovernor;/);
    expect(declared(contract('voice-runtime.ts'), 'RuntimeCapabilities')).toMatch(/speechToSpeech: boolean;/);
  });
});
