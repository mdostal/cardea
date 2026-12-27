// What a person reads in the browser names the page and button, never a command; the terminal keeps its own words
// (PANT-3649). Only the words differ: what runs and what is allowed is the same on both.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { HomePath } from '../../src/home/resolve.js';
import { createOperationContext, readOnPage } from '../../src/operations/context.js';
import { operatorAddressSetOperation } from '../../src/operations/ops/operator-address.js';
import type { OperationServices } from '../../src/operations/types.js';
import { OperatorAddressError } from '../../src/operator-address/port.js';
import { NOT_SIGNED_IN_PAGE, tailscaleProvider } from '../../src/operator-address/tailscale.js';
import type { Slug } from '../../src/store/slug.js';
import type { WhereServices } from '../../src/where/services.js';
import { RENT_ON_THE_PAGE, settleWhere } from '../../src/wizard/where-setup.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const home = '/nonexistent/cardea-home' as HomePath;
const slug = 'studio' as Slug;

describe('Tailscale not signed in', () => {
  it('the terminal keeps tailscale login; the page names the Tailscale app and Use Tailscale', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cardea-page-words-'));
    dirs.push(dir);
    // No onSignInUrl: a signed-out client is refused rather than signed in.
    const provider = tailscaleProvider({
      command: {
        binary: process.execPath,
        prefixArgs: [fileURLToPath(new URL('../support/fake-tailscale.mjs', import.meta.url)), dir, 'ok'],
      },
    });
    const refused = await provider.prepare({ host: '127.0.0.1', port: 8752 }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(OperatorAddressError);
    const error = refused as OperatorAddressError;
    expect(error.code).toBe('not_signed_in');
    expect(error.message).toContain('tailscale login');
    expect(error.page).toBe(NOT_SIGNED_IN_PAGE);
    expect(NOT_SIGNED_IN_PAGE).toContain('press Use Tailscale again');
    expect(NOT_SIGNED_IN_PAGE).not.toMatch(/tailscale login|terminal|\brun\b/i);
  });
});

describe('operator_address.set words by surface', () => {
  const services = {
    operatorAddress: {
      set: async () => {
        throw new OperatorAddressError('not_signed_in', 'terminal words: run tailscale login', 'page words');
      },
    },
  } as unknown as OperationServices;
  const refusal = (ctx: Parameters<typeof operatorAddressSetOperation.handler>[0]) =>
    operatorAddressSetOperation.handler(ctx, { provider: 'tailscale' }).then(
      () => '',
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );

  it('the page reads the page form, asked there or approved from there', async () => {
    expect(await refusal(createOperationContext({ home, via: 'api', services }))).toBe('page words');
    // An approval asked in the browser runs as the terminal would, and is still read on the page.
    expect(await refusal(createOperationContext({ home, via: 'cli', requestedVia: 'api', services }))).toBe(
      'page words',
    );
  });

  it('the terminal and MCP keep the terminal form', async () => {
    expect(await refusal(createOperationContext({ home, via: 'cli', services }))).toBe(
      'terminal words: run tailscale login',
    );
    expect(await refusal(createOperationContext({ home, via: 'mcp', services }))).toBe(
      'terminal words: run tailscale login',
    );
  });

  it('readOnPage is the operator API, or an approval asked there', () => {
    expect(readOnPage({ via: 'api' })).toBe(true);
    expect(readOnPage({ via: 'cli', requestedVia: 'api' })).toBe(true);
    expect(readOnPage({ via: 'cli' })).toBe(false);
    expect(readOnPage({ via: 'cli', requestedVia: 'mcp' })).toBe(false);
    expect(readOnPage({ via: 'mcp' })).toBe(false);
  });
});

describe("setup's where lines", () => {
  const rental = { 'where.place': 'rent-server', 'where.provider': 'host.hetzner' };
  const atBoot = { 'where.place': 'this-machine', 'where.start_at_boot': true, 'where.service': 'systemd' };
  const where = {} as WhereServices;

  it('renting a server: the page names Settings, Where it runs; the terminal keeps the commands', async () => {
    expect(await settleWhere(where, home, slug, rental, { via: 'api', onPage: true })).toEqual([RENT_ON_THE_PAGE]);
    expect(RENT_ON_THE_PAGE).not.toContain('cardea ');
    const terminal = await settleWhere(where, home, slug, rental, { via: 'cli' });
    expect(terminal.join(' ')).toContain('cardea host quote --provider host.hetzner');
  });

  it('start at boot from the page names the Start Cardea at boot button, and installs nothing', async () => {
    expect(await settleWhere(where, home, slug, atBoot, { via: 'api', onPage: true })).toEqual([
      'where: to start Cardea with the computer, press Start Cardea at boot on Settings, Where it runs.',
    ]);
    // MCP (the setup chat) keeps the command it can hand on.
    expect(await settleWhere(where, home, slug, atBoot, { via: 'mcp' })).toEqual([
      'where: a person installs the service at the terminal: cardea where service install --kind systemd',
    ]);
  });
});
