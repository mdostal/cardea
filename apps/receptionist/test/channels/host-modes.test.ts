// S1.35 (s1-console-channel): in message_only mode the host gives the engine no
// targets, so a forward the model proposes becomes a message, and the call
// opens with the message-only line.
import { describe, expect, it } from 'vitest';
import { receptionistLine } from '../../src/channels/console/render.js';
import { createScreeningPolicy } from '../../src/screening/index.js';
import { baseConfig } from '../screening/fixtures.js';
import { conversationFixture, runScriptedConversation } from '../support/scripted-conversation.js';

describe('conversation host modes', () => {
  it('message_only never forwards', async () => {
    const config = baseConfig();
    const run = await runScriptedConversation(conversationFixture('fit-forward.convo.yaml'), {
      config,
      mode: 'message_only',
    });

    expect(run.lines[0]).toBe(receptionistLine(createScreeningPolicy(config).openingLine('message_only')));
    expect(run.outcome).toMatchObject({ kind: 'message_taken', why: 'operator_unavailable' });
    expect(run.transcript).not.toContain('forward');
    expect(run.message?.callerName).toBe('Riley Sample');
  });

  it('screen mode opens with the greeting', async () => {
    const config = baseConfig();
    const run = await runScriptedConversation(conversationFixture('fit-forward.convo.yaml'), { config });
    expect(run.lines[0]).toBe(receptionistLine(createScreeningPolicy(config).openingLine('screen')));
  });
});
