// `cardea doctor` findings for the shared page (PANT-4911): silent when not set up; otherwise reports
// whether it runs, on which address, and which company it cannot reach.
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cliServices } from '../../src/cli/services.js';
import { runDoctor } from '../../src/core/doctor.js';
import { doorDoctorFindings } from '../../src/door/doctor.js';
import { openDoorStore } from '../../src/door/store.js';
import type { HomePath } from '../../src/home/resolve.js';
import * as doors from '../../src/operations/interactive/door.js';
import { captureLogger } from '../http/support.js';
import { onCleanup } from '../store/fixtures.js';
import { freePorts } from '../support/free-port.js';
import { testHomeRoot } from '../support/test-home.js';
import { company } from './support.js';

const NAME = ['desk', 'example', 'ts', 'net'].join('.');

describe('door doctor check (PANT-4911)', () => {
  it('stays silent when the shared page is not set up', async () => {
    const config = mkdtempSync(join(testHomeRoot(), 'doctor-empty-'));
    expect(await doorDoctorFindings({ XDG_CONFIG_HOME: config })).toEqual([]);
  });

  it('reports running state, address, and any company it cannot reach', async () => {
    const one = await company('one', 'Marigold');
    const two = await company('two', 'Cedar');
    const config = mkdtempSync(join(testHomeRoot(), 'doctor-cfg-'));
    const port = await freePorts();
    const env = { XDG_CONFIG_HOME: config, CARDEA_DOOR_PORT: String(port), CARDEA_TEST: '1', HOME: testHomeRoot() };
    const io: doors.DoorIo = {
      env,
      isTerminal: true,
      services: cliServices(env),
      write: () => {},
      logger: captureLogger().log,
    };

    await doors.runDoorAdd(one.home, io);
    await doors.runDoorAdd(two.home, io);
    const store = openDoorStore(join(config, 'cardea', 'door') as HomePath);
    store.setAddress({ url: `https://${NAME}`, port: 443 });

    // Stopped door, both companies running.
    const stopped = await doorDoctorFindings(env);
    expect(stopped).toContainEqual(
      expect.objectContaining({
        level: 'warn',
        message: expect.stringContaining(`not running (address https://${NAME}/ui/)`),
      }),
    );
    expect(stopped).toContainEqual(
      expect.objectContaining({
        level: 'ok',
        message: expect.stringContaining('all 2 reachable'),
      }),
    );

    // Start the door directly without Tailscale check (clear address temporarily, start, restore address).
    store.clearAddress();
    const running = await doors.runDoorServe(io);
    onCleanup(() => running.close());
    store.setAddress({ url: `https://${NAME}`, port: 443 });

    // Running door, both companies reachable.
    const up = await doorDoctorFindings(env);
    expect(up).toContainEqual(
      expect.objectContaining({
        level: 'ok',
        message: `Shared page (door): running at https://${NAME}/ui/`,
      }),
    );
    expect(up).toContainEqual(
      expect.objectContaining({
        level: 'ok',
        message: expect.stringContaining('Example Marigold, Example Cedar'),
      }),
    );

    // Stop one company: doctor names the unreachable company.
    await two.stop();
    const partial = await doorDoctorFindings(env);
    expect(partial).toContainEqual(
      expect.objectContaining({
        level: 'ok',
        message: `Shared page (door): running at https://${NAME}/ui/`,
      }),
    );
    expect(partial).toContainEqual(
      expect.objectContaining({
        level: 'warn',
        message: expect.stringContaining('Shared page cannot reach Example Cedar'),
      }),
    );

    // Also surfaced through runDoctor() itself.
    const all = await runDoctor({ home: one.home, env });
    expect(all).toContainEqual(
      expect.objectContaining({
        level: 'ok',
        message: `Shared page (door): running at https://${NAME}/ui/`,
      }),
    );
    expect(all).toContainEqual(
      expect.objectContaining({
        level: 'warn',
        message: expect.stringContaining('Shared page cannot reach Example Cedar'),
      }),
    );
  });
});
