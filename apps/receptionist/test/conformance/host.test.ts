// PANT-3029, PANT-3032: one host suite runs against every built server provider, each over its fake API.
import { Secret } from '@cardea/conversation';
import * as vitest from 'vitest';
import { IONOS } from '../../src/adapters/host/ionos.js';
import { OVH } from '../../src/adapters/host/ovh-us.js';
import { VULTR } from '../../src/adapters/host/vultr.js';
import { fakeIonos, IONOS_TOKEN } from '../support/fake-ionos.js';
import { fakeOvh } from '../support/fake-ovh.js';
import { fakeVultr, VULTR_TOKEN } from '../support/fake-vultr.js';
import { type HostFixture, hostConformance } from './host.suite.js';

hostConformance(
  {
    id: OVH,
    create: async (): Promise<HostFixture> => {
      const ovh = fakeOvh();
      return {
        ...ovh,
        id: OVH,
        token: Secret.of('sample-access'),
        confirmation: Secret.of('sample-email'),
        region: 'US-EAST-VA',
        badRegion: 'EU-WEST-GRA',
      };
    },
  },
  vitest,
);

hostConformance(
  {
    id: IONOS,
    create: async (): Promise<HostFixture> => {
      const ionos = fakeIonos();
      return { ...ionos, id: IONOS, token: Secret.of(IONOS_TOKEN), region: 'us/las', badRegion: 'us/zzz' };
    },
  },
  vitest,
);

hostConformance(
  {
    id: VULTR,
    create: async (): Promise<HostFixture> => {
      const vultr = fakeVultr();
      return { ...vultr, id: VULTR, token: Secret.of(VULTR_TOKEN), region: 'ewr', badRegion: 'zzz' };
    },
  },
  vitest,
);
