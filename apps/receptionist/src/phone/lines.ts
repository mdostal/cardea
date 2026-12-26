import { roleAudienceOf } from '../assistants/audience.js';
import { allowedAssistants } from '../assistants/model.js';
import { assistantsIn, withRegistry } from '../assistants/store.js';
import type { HomePath } from '../home/resolve.js';
import { OperationError } from '../operations/registry.js';
import { createRouteBindings } from '../public/binding.js';
import { newRouteId } from '../public/route-id.js';
import { receptionistSettings } from '../settings/service.js';
import type { Slug } from '../store/slug.js';
import { openSystemStore } from '../store/system-store.js';

export interface PhoneEntry {
  number: string;
  account: Slug;
  target: Slug | null;
  carrier: string;
  channel: string;
  provider_id: string;
  route: string;
  label: string;
  assistant: string | null;
  allowed: string;
  bound: number;
  last_call: number | null;
}

const selection = `select l.*, a.slug account, t.slug target from phone_lines l
join receptionists a on a.id=l.account_id left join receptionists t on t.id=l.target_id`;

export function lines(home: HomePath) {
  return withRegistry(home, (store) =>
    store.all<PhoneEntry>(selection + ' where target_id is not null order by number'),
  );
}

export function byRoute(home: HomePath, route: string) {
  return withRegistry(home, (store) => store.get<PhoneEntry>(selection + ' where route=?', [route]));
}

export async function addLine(
  home: HomePath,
  account: Slug,
  carrier: string,
  channel: string,
  number: string,
  id: string,
  legacyRoute?: string,
) {
  const route = legacyRoute ?? newRouteId();
  return withRegistry(home, (store) =>
    store.transaction(async (tx) => {
      const role = (await assistantsIn(home, tx)).pairings.find((p) => p.role === account);
      if (!role || role.audience === 'inside')
        throw new OperationError('Only an outside receptionist can take public calls.');
      const result = await tx.run(
        `insert into phone_lines(number,account_id,target_id,carrier,channel,provider_id,route)
 select ?,id,id,?,?,?,? from receptionists where slug=? and state='ready'
 on conflict(number) do nothing`,
        [number, carrier, channel, id, route, account],
      );
      if (!result.changes && !legacyRoute) throw new OperationError('That number is already registered.');
      return tx.get<PhoneEntry>(selection + ' where number=?', [number]);
    }),
  );
}

export function markBound(home: HomePath, route: string, bound: boolean) {
  return withRegistry(home, (store) =>
    store.run('update phone_lines set bound=? where route=?', [Number(bound), route]),
  );
}

export function recordCall(home: HomePath, route: string) {
  return withRegistry(home, (store) =>
    store.run('update phone_lines set last_call=? where route=?', [Date.now(), route]),
  );
}

export interface Assignment {
  target: string;
  assistant: string;
  allowed: string[];
  label: string;
}
export function changeLine(home: HomePath, number: string, can: (slug: string) => boolean, next?: Assignment) {
  return withRegistry(home, (store) =>
    store.transaction(async (tx) => {
      const old = await tx.get<PhoneEntry>(selection + ' where number=?', [number]);
      if (!old?.target || !can(old.account) || !can(old.target) || (next && !can(next.target)))
        throw new OperationError('Number or receptionist unavailable.');
      if (!next) {
        await tx.run(
          "update phone_lines set target_id=null, bound=0, assistant=null, allowed='[]', label='', last_call=null where number=?",
          [number],
        );
        return;
      }
      const role = (await assistantsIn(home, tx)).pairings.find((p) => p.role === next.target);
      if (!role || role.audience === 'inside')
        throw new OperationError('An inside receptionist answers the team only and cannot take public calls.');
      const allowed = [...new Set([next.assistant, ...next.allowed])];
      if (allowed.some((a) => !allowedAssistants(role).includes(a)))
        throw new OperationError('Choose only assistants allowed by that receptionist.');
      const result = await tx.run(
        `update phone_lines set target_id=(select id from receptionists where slug=?),
 assistant=?, allowed=?, label=? where number=? and exists(select 1 from receptionists where slug=? and state='ready')`,
        [next.target, next.assistant, JSON.stringify(allowed), next.label, number, next.target],
      );
      if (!result.changes) throw new OperationError('That receptionist is not ready.');
    }),
  );
}

// Retain the original opaque webhook, including across restarts and moves.
export async function importLines(home: HomePath) {
  const system = await openSystemStore(home);
  try {
    const bindings = createRouteBindings(system);
    for (const row of await system.listReceptionists()) {
      if (row.state !== 'ready') continue;
      const read = await receptionistSettings(home, row.slug);
      if (!read.ok) continue;
      const { numbers, channel } = read.settings.document.adapters;
      if (channel?.id === 'channel.phone-sip') {
        if ((await roleAudienceOf(home, row.slug)) === 'inside') continue;
        const trunk = channel.settings as { numbers: string[] };
        for (const number of trunk.numbers) {
          await addLine(home, row.slug, 'numbers.sip-trunk', channel.id, number, number, newRouteId());
        }
        continue;
      }
      const settings = numbers?.settings as { e164?: string; numberId?: string } | undefined;
      if (!settings?.e164 || !settings.numberId || !numbers || !channel?.id.startsWith('channel.phone-')) continue;
      const { routeId } = await bindings.bindRoute({ receptionistId: row.id }, channel.id);
      if (await system.phoneRoute?.(routeId)) continue;
      if ((await roleAudienceOf(home, row.slug)) === 'inside') continue;
      await addLine(home, row.slug, numbers.id, channel.id, settings.e164, settings.numberId, routeId);
    }
  } finally {
    await system.close();
  }
}
