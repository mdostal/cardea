import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { readInstalledCharacter } from '../../src/character/store.js';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { EXCLUSIONS } from '../../src/control/exclusions.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import type { HomePath } from '../../src/home/resolve.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import { approvalRequiredList, createOperationRegistry } from '../../src/operations/registry.js';
import type { OperationServices } from '../../src/operations/types.js';
import { meetingsOf, type SettingsDocument } from '../../src/settings/schema.js';
import { fakeFlayr, install } from '../adapters/flayr-fake.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { settingsHome } from '../settings/helpers.js';
import { exchange, pair, SAME_ORIGIN, signIn, uiServer } from './ui/support.js';

const stubDeps = {
  home: '/tmp/cardea-surface-test' as HomePath,
  services: {} as OperationServices,
};

describe('R0.18 approval-required surfaces', () => {
  it('refuses to build an operation with no surface enabled', () => {
    expect(() =>
      createOperationRegistry([
        {
          name: 'orphan.op',
          description: 'Has no surface.',
          input: z.strictObject({}),
          output: z.strictObject({ ok: z.literal(true) }),
          surfaces: { cli: false, api: false, mcp: false },
          scopes: ['read'],
          mutates: false,
          async handler() {
            return { ok: true as const };
          },
        },
      ]),
    ).toThrow(/orphan\.op/);
  });

  it('approval-required class is exact', () => {
    expect(approvalRequiredList(operations)).toMatchInlineSnapshot(`
      [
        {
          "operation": "a2a.peers.add",
          "when": "always",
        },
        {
          "operation": "a2a.peers.rotate",
          "when": "always",
        },
        {
          "operation": "assistants.greetings.set",
          "when": "always",
        },
        {
          "operation": "assistants.set",
          "when": "always",
        },
        {
          "operation": "brief.daily.set",
          "when": "choosing or changing the destination, or include_text on",
        },
        {
          "operation": "calls.improve.accept",
          "when": "a proposal for persona.*, improve.style_notes or improve.knowledge_drafts",
        },
        {
          "operation": "calls.improve.apply",
          "when": "always",
        },
        {
          "operation": "channels.audience",
          "when": "audience=guests",
        },
        {
          "operation": "channels.connect",
          "when": "always",
        },
        {
          "operation": "character.flayr.unlink",
          "when": "always",
        },
        {
          "operation": "character.import",
          "when": "onto a receptionist (--slug) or from a local folder",
        },
        {
          "operation": "character.place",
          "when": "always",
        },
        {
          "operation": "character.refresh",
          "when": "always",
        },
        {
          "operation": "character.remove",
          "when": "always",
        },
        {
          "operation": "contacts.forget",
          "when": "always",
        },
        {
          "operation": "contacts.identities.link",
          "when": "always",
        },
        {
          "operation": "contacts.outbox.send",
          "when": "always",
        },
        {
          "operation": "contacts.sink.propose",
          "when": "always",
        },
        {
          "operation": "desk.connection.configure",
          "when": "always",
        },
        {
          "operation": "desk.rules.set",
          "when": "always",
        },
        {
          "operation": "dispatch.submit",
          "when": "always",
        },
        {
          "operation": "dispatch.webhook.set",
          "when": "always",
        },
        {
          "operation": "dm.configure",
          "when": "always",
        },
        {
          "operation": "drive.connect",
          "when": "always",
        },
        {
          "operation": "drive.disconnect",
          "when": "always",
        },
        {
          "operation": "host.inspect",
          "when": "always",
        },
        {
          "operation": "host.release",
          "when": "always",
        },
        {
          "operation": "host.rent",
          "when": "always",
        },
        {
          "operation": "intake.apply",
          "when": "always",
        },
        {
          "operation": "knowledge.add",
          "when": "public=true or level assigned",
        },
        {
          "operation": "knowledge.approve",
          "when": "always: it makes entries public",
        },
        {
          "operation": "knowledge.facts.share",
          "when": "always: callers may hear the facts",
        },
        {
          "operation": "knowledge.import",
          "when": "public or level assigned, except dry runs",
        },
        {
          "operation": "knowledge.publish",
          "when": "always: callers may hear the facts",
        },
        {
          "operation": "knowledge.update",
          "when": "public=true",
        },
        {
          "operation": "meetings.companion.slack.set",
          "when": "always",
        },
        {
          "operation": "meetings.companion.slack.verify",
          "when": "always",
        },
        {
          "operation": "meetings.joiners.add",
          "when": "always",
        },
        {
          "operation": "meetings.notes_to.set",
          "when": "choosing or changing the destination",
        },
        {
          "operation": "meetings.research",
          "when": "in_calls other than off, depth deep, drive on, or clearing the override",
        },
        {
          "operation": "meetings.stance",
          "when": "stance other than notes, or answer_to_name other than off",
        },
        {
          "operation": "meetings.transcript.auto",
          "when": "always",
        },
        {
          "operation": "meetings.yours.choose",
          "when": "busy leaves out a calendar that counts as busy now",
        },
        {
          "operation": "meetings.yours.notes",
          "when": "calendars adds one, or per_day is higher than now",
        },
        {
          "operation": "memory.account.import",
          "when": "dry_run is false (writes account records)",
        },
        {
          "operation": "memory.account.set",
          "when": "writes a per-caller account record",
        },
        {
          "operation": "memory.cards.build",
          "when": "dry_run is false (sends stored calls to the model)",
        },
        {
          "operation": "memory.export",
          "when": "always",
        },
        {
          "operation": "memory.move",
          "when": "copies caller cards and conversations to another memory adapter",
        },
        {
          "operation": "numbers.assign",
          "when": "always",
        },
        {
          "operation": "numbers.fallback",
          "when": "always",
        },
        {
          "operation": "numbers.name_lookup",
          "when": "always",
        },
        {
          "operation": "numbers.release",
          "when": "always",
        },
        {
          "operation": "operator_address.set",
          "when": "always",
        },
        {
          "operation": "outgoing.settle",
          "when": "left=no: it did not go out, so it may be sent again",
        },
        {
          "operation": "outreach.unmark",
          "when": "always",
        },
        {
          "operation": "phone_agent.publish",
          "when": "always",
        },
        {
          "operation": "phone_agent.remove",
          "when": "always",
        },
        {
          "operation": "policy.import",
          "when": "always",
        },
        {
          "operation": "public_address.fixed",
          "when": "always",
        },
        {
          "operation": "public_address.set",
          "when": "always",
        },
        {
          "operation": "quarantine.release",
          "when": "always",
        },
        {
          "operation": "receptionist.add",
          "when": "persona.sound other than casual, persona.offers given, any context_asks line given, an own sentence for recorded calls, a role for the team only or reading internal levels, a pairing across the wall, or an assistant described in own words",
        },
        {
          "operation": "receptionist.answers_for",
          "when": "always",
        },
        {
          "operation": "receptionist.backup",
          "when": "always",
        },
        {
          "operation": "receptionist.remove",
          "when": "always",
        },
        {
          "operation": "receptionist.restore",
          "when": "always",
        },
        {
          "operation": "roles.assign",
          "when": "an assistant would hold both an outside and an inside role",
        },
        {
          "operation": "room_sound.add",
          "when": "always",
        },
        {
          "operation": "scenario.apply",
          "when": "always",
        },
        {
          "operation": "settings.adapter",
          "when": "always",
        },
        {
          "operation": "settings.forward.set",
          "when": "always",
        },
        {
          "operation": "settings.install.set",
          "when": "always",
        },
        {
          "operation": "settings.rules.set",
          "when": "it lets callers hear more: the first answer/account rules, another source/key, more entries, lower assurance floor, or a never-say phrase removed",
        },
        {
          "operation": "settings.set",
          "when": "response_rules.may_respond=true | level=responding | contacts_sink.auto_send=true | recording.* | safety.* | notices.* | replies.hold=off | human_review.{reply,new_message}=off | identity.* | knowledge.levels | memory.mention_first | retention.*=<days> | retention.card_follows_transcripts=true | meetings.keep_days=<days> | meetings.{auto_join,trusted_organisers.*,select,invite_address,record_audio,dial_in.{allowed,notes,allowed_countries},order,max_minutes,max_joins_per_day,say_title,when_not_ready,few_entries_ok,room_picture} | meetings.stance=<all but notes> | meetings.answer_to_name=true | meetings.with_operator=<all but listen> | meetings.cover.mode=cover | handover.{through,ring_seconds,unanswered} | sellers.* | speech.pronunciations.* | chattiness | persona.* | improve.{auto.*,bar,budget_cents} | research.* | autonomy.<connection>=<a more autonomous mode>",
        },
        {
          "operation": "settings.wizard",
          "when": "always",
        },
        {
          "operation": "setup.apply",
          "when": "always",
        },
        {
          "operation": "setup.chrome",
          "when": "always",
        },
        {
          "operation": "share.approve",
          "when": "always",
        },
        {
          "operation": "share.repository",
          "when": "setting the address",
        },
        {
          "operation": "share.set",
          "when": "switching it on",
        },
        {
          "operation": "storage.backup",
          "when": "always",
        },
        {
          "operation": "storage.connect",
          "when": "always",
        },
        {
          "operation": "threads.owner.set",
          "when": "always",
        },
        {
          "operation": "token.rotate",
          "when": "always",
        },
        {
          "operation": "trust.promote",
          "when": "always",
        },
        {
          "operation": "update.apply",
          "when": "always",
        },
        {
          "operation": "update.auto",
          "when": "always",
        },
        {
          "operation": "update.mode",
          "when": "mode=auto",
        },
        {
          "operation": "update.source",
          "when": "always",
        },
        {
          "operation": "update.window",
          "when": "minutes=<fewer than now>",
        },
        {
          "operation": "value.autonomy.set",
          "when": "a level above the one in force for that kind",
        },
        {
          "operation": "value.policy.apply",
          "when": "always",
        },
        {
          "operation": "where.answer",
          "when": "always",
        },
        {
          "operation": "where.move",
          "when": "always",
        },
        {
          "operation": "where.pack",
          "when": "always",
        },
        {
          "operation": "where.receive",
          "when": "always",
        },
        {
          "operation": "where.unpack",
          "when": "always",
        },
      ]
    `);
  });

  it('excluded operations are absent from the mcp tool list', () => {
    const mcp = createMcpServer(operations, stubDeps, { scope: 'full' });
    const toolNames = new Set(mcp.operations.map((op) => op.name));
    for (const ex of EXCLUSIONS) {
      if (!ex.mcp) {
        expect(toolNames.has(ex.name)).toBe(false);
      }
    }
    expect(toolNames.has('init')).toBe(false);
    expect(toolNames.has('token show')).toBe(false);
  });

  it('secret entry and token show are terminal only', async () => {
    const secretEntry = EXCLUSIONS.find((e) => e.name === 'secret entry');
    const tokenShow = EXCLUSIONS.find((e) => e.name === 'token show');
    expect(secretEntry).toBeDefined();
    expect(secretEntry?.cli).toBe(true);
    expect(secretEntry?.api).toBe(false);
    expect(secretEntry?.mcp).toBe(false);
    expect(secretEntry?.why_not_cli_or_api).toBeTruthy();
    expect(secretEntry?.why_not_mcp).toBeTruthy();

    expect(tokenShow).toBeDefined();
    expect(tokenShow?.cli).toBe(true);
    expect(tokenShow?.api).toBe(false);
    expect(tokenShow?.mcp).toBe(false);
    expect(tokenShow?.why_not_cli_or_api).toBeTruthy();
    expect(tokenShow?.why_not_mcp).toBeTruthy();

    // Absent from MCP tool list and direct call returns unsupported_surface.
    const mcp = createMcpServer(operations, stubDeps, { scope: 'full' });
    const mcpToolNames = mcp.operations.map((op) => op.name);
    expect(mcpToolNames).not.toContain('token show');
    expect(mcpToolNames).not.toContain('secret entry');

    const tokenShowCall = await mcp.callTool('token show', {});
    expect(tokenShowCall.isError).toBe(true);
    expect(JSON.parse(tokenShowCall.content[0]?.text ?? '{}').error.code).toBe('unsupported_surface');

    const secretEntryCall = await mcp.callTool('secret entry', {});
    expect(secretEntryCall.isError).toBe(true);
    expect(JSON.parse(secretEntryCall.content[0]?.text ?? '{}').error.code).toBe('unsupported_surface');

    // Absent from OpenAPI document and direct API call returns unsupported_surface.
    const app = Fastify();
    await app.register(createApiPlugin(operations, stubDeps));
    const specRes = await app.inject({ method: 'GET', url: '/api/v1/openapi.json' });
    expect(specRes.statusCode).toBe(200);
    const paths = Object.keys(specRes.json().paths ?? {});
    expect(paths).not.toContain('/api/v1/operations/token show');
    expect(paths).not.toContain('/api/v1/operations/secret entry');
    expect(paths).not.toContain('/api/v1/operations/init');

    const directRes = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/token%20show',
      headers: { 'content-type': 'application/json' },
      payload: {},
    });
    expect(directRes.json().error.code).toBe('unsupported_surface');
    await app.close();
  });

  it('S20.23: meetings.room_picture=ask over the API waits for `cardea approve`', async () => {
    const h = await settingsHome();
    const roomPicture = async () => meetingsOf((await h.stored('studio')).document as SettingsDocument).room_picture;
    expect(await roomPicture()).toBe('off');
    const approvals = createTerminalApprovals({ home: h.home, ops: operations, services: h.service as never });
    const app = createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, { home: h.home, services: h.service as never, approvals }),
    });
    await app.ready();
    const set = await app.inject({
      method: 'POST',
      url: '/api/v1/operations/settings.set',
      headers: bearer(TOKEN),
      payload: { slug: 'studio', key: 'meetings.room_picture', value: 'ask' },
    });
    await app.close();
    expect(set.statusCode, set.body).toBe(202);
    const id = set.json().data.pending_approval.id as string;
    expect(id).toEqual(expect.any(String));
    expect(await roomPicture()).toBe('off');

    const approved = await h.run(['approve', id], {
      isTerminal: true,
      ask: async (question: string) => /Type "([A-Z0-9]+)" to apply this change/.exec(question)?.[1] ?? '',
      confirm: async () => true,
    });
    expect(approved.code, approved.err).toBe(0);
    expect(await roomPicture()).toBe('ask');
  });

  it('S20.92: a worn character refresh waits for browser approval from a session covering the install', async () => {
    const { bible } = fakeFlayr();
    const { h } = await install();
    const worn = readInstalledCharacter(h.home, 'studio');
    const id = worn?.id ?? '';
    expect(id).not.toBe('');
    const added = await h.run([
      'receptionist',
      'add',
      'annex',
      '--brand',
      'Example Annex',
      '--blurb',
      'Front desk.',
      '--no-record-audio',
      '--yes',
    ]);
    expect(added.code, added.err).toBe(0);
    const app = uiServer(h.home, { services: h.services as never });
    try {
      const { token } = await signIn(app, h.home);
      const post = (url: string, payload: object, bearer = token) =>
        app.inject({
          method: 'POST',
          url: `/api/v1/${url}`,
          headers: { ...SAME_ORIGIN, authorization: `Bearer ${bearer}` },
          payload,
        });
      bible.identity.name = 'Example Desk Renamed';
      const changes = await post('operations/character.flayr.changes', { id });
      expect(changes.statusCode, changes.body).toBe(200);
      expect(changes.json().data).toMatchObject({
        id,
        worn_by: expect.arrayContaining(['studio']),
        changed: expect.arrayContaining(['name']),
      });

      const fingerprint = changes.json().data.expect;
      for (const input of [{ id }, { slug: 'studio', expect: fingerprint }]) {
        const request = await post('operations/character.refresh', input);
        expect(request.statusCode, request.body).toBe(202);
        const approval = request.json().data.pending_approval.id;
        const blocked = await post('ui/approval', { id: approval, decision: 'approve' });
        expect(blocked.statusCode, blocked.body).toBe(403);
        expect(blocked.json().error.message).toContain('terminal');
      }
      const asked = await post('operations/character.refresh', { id, expect: fingerprint });
      expect(asked.statusCode, asked.body).toBe(202);
      const pending = asked.json().data.pending_approval.id as string;
      expect(readInstalledCharacter(h.home, 'studio')?.manifest.name).toBe(worn?.manifest.name);
      const { code } = await pair(h.home, '--receptionist', 'annex');
      const limited = await exchange(app, { code, device: 'Annex only' });
      expect(limited.statusCode).toBe(200);
      const decision = { id: pending, decision: 'approve' };
      const refused = await post('ui/approval', decision, limited.json().token);
      expect(refused.statusCode, refused.body).toBe(403);
      expect(readInstalledCharacter(h.home, 'studio')?.manifest.name).toBe(worn?.manifest.name);

      expect((await post('ui/approval', { id: pending, decision: 'show' })).json().terminal_only).toBe(false);
      const approved = await post('ui/approval', decision);
      expect(approved.statusCode, approved.body).toBe(200);
      expect(readInstalledCharacter(h.home, 'studio')?.manifest.name).toBe('Example Desk Renamed');
    } finally {
      await app.close();
    }
  });
});
