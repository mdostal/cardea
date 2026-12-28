// The registry file is opened again for every public request. SQLite waits for another connection's lock
// without letting the process do anything else, so an open that took a write lock could stop, and then
// fail, a write of this very process (found by j3-dial-in-join's test over the running service).
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PHONE_TWILIO_ID } from '../../src/adapters/channel/phone-twilio/adapter.js';
import { createRouteBindings } from '../../src/public/binding.js';
import { openStore } from '../../src/store/sqlite.js';
import { INSTANCE_DB, openSystemStore, REGISTRY_APPLICATION_ID } from '../../src/store/system-store.js';
import { addReceptionist, makeHome } from './fixtures.js';

describe('opening the registry', () => {
  it('takes no write lock once the file is set up', async () => {
    const home = makeHome();
    const first = await openSystemStore(home);
    const { id } = await addReceptionist(home, first, 'front-desk');
    const { routeId } = await createRouteBindings(first).bindRoute({ receptionistId: id }, PHONE_TWILIO_ID);
    await first.close();

    const writer = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
    await writer.transaction(async (tx) => {
      await tx.run("insert into meta (key, value) values ('held', 'yes')");
      const startedAt = Date.now();
      const second = await openSystemStore(home);
      expect(second.instanceId).toBe(first.instanceId);
      const again = await createRouteBindings(second).bindRoute({ receptionistId: id }, PHONE_TWILIO_ID);
      expect(again.routeId).toBe(routeId);
      await second.close();
      expect(Date.now() - startedAt).toBeLessThan(2_000);
    });
    await writer.close();
  });
});
