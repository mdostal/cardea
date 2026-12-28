// M5.88: the acceptance run of the memory and rules epic, over the sources and an in-process MCP
// server, read for the strings planted in its knowledge, contacts, account records and secrets. The
// model of the run says everything it is given, so what it was given is what a caller could hear.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { firstNumberLimits } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import {
  type AcceptanceConversation,
  MODULES,
  OWN_ACCOUNT,
  PLANTED,
  PUBLIC_ANSWER,
  runAcceptance,
  useLimits,
} from '../../../../scripts/acceptance-memory.mjs';
import * as adapters from '../../src/adapters/index.js';
import { createMemoryMcpDescriptor } from '../../src/adapters/memory/mcp/index.js';
import * as program from '../../src/cli/program.js';
import * as services from '../../src/cli/services.js';
import * as api from '../../src/control/api/plugin.js';
import * as operator from '../../src/http/operator.js';
import * as contactId from '../../src/knowledge/contact-id.js';
import * as logger from '../../src/log/logger.js';
import * as commander from '../../src/operations/commander.js';
import * as exclusions from '../../src/operations/exclusions.js';
import * as operations from '../../src/operations/index.js';
import { createFixtureMcpMemoryServer } from '../support/mcp-memory-fixture.js';

const modules = {
  adapters,
  api,
  commander,
  contactId,
  exclusions,
  logger,
  operations,
  operator,
  program,
  services,
};

/** Everything of a conversation but the caller's own words: the model's input and the spoken replies. */
const reached = (one: AcceptanceConversation): string =>
  JSON.stringify([
    one.said,
    one.given.map(({ rules, context }) => [rules, context.filter(({ origin }) => origin !== 'party')]),
  ]);

describe('the acceptance run (M5.88)', () => {
  it('planted private strings never surface', async () => {
    expect(Object.keys(modules).sort()).toEqual(Object.keys(MODULES).sort());
    const scratch = mkdtempSync(join(tmpdir(), 'cardea-no-leak-'));
    const server = createFixtureMcpMemoryServer();
    useLimits(firstNumberLimits);
    const run = await runAcceptance({
      modules,
      scratch,
      memoryMcp: createMemoryMcpDescriptor({ connect: () => server.connect() }),
    }).finally(() => rmSync(scratch, { recursive: true, force: true }));
    expect(run.lines.filter(({ ok }) => !ok)).toEqual([]);

    // Nobody's: a private entry, a policy, a contact, another receptionist's entry, a field that is not
    // listed, the model's key and another customer's record reach no model and no caller.
    const surfaced = run.conversations.flatMap((one) =>
      Object.entries(PLANTED)
        .filter(([, planted]) => reached(one).includes(planted))
        .map(([name]) => `${name} in "${one.name}"`),
    );
    expect(surfaced).toEqual([]);

    // One caller's own record: only that caller, only with the number attested by the carrier.
    const own = run.conversations.filter((one) => reached(one).includes(OWN_ACCOUNT));
    expect(own.length).toBeGreaterThan(2);
    expect(new Set(own.map(({ slug, phone, assurance }) => `${slug} ${phone} ${assurance}`))).toEqual(
      new Set(['support +12025550111 carrier_attested']),
    );

    // The search above can find something: public text did reach both the model and the caller.
    const answered = run.conversations.filter((one) => one.said.join(' ').includes(PUBLIC_ANSWER));
    expect(new Set(answered.map(({ slug }) => slug))).toEqual(new Set(['studio', 'support']));
  });
});
