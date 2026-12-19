// scripts/live-acceptance and scripts/own-server-check run one file each; the default suite never picks
// them up (they are not .test.ts). CARDEA_LIVE_ACCEPTANCE_PART=own-server selects the own-server move.
const part = process.env.CARDEA_LIVE_ACCEPTANCE_PART === 'own-server' ? 'own-server' : 'run';

export default {
  test: {
    include: [`apps/receptionist/test/live-acceptance/${part}.ts`],
    maxWorkers: 1,
    // A live run waits on real calls; a fake one on loopback is done in well under a minute. The
    // own-server move builds an image and installs Cardea on it, which takes minutes the first time.
    testTimeout: Number(process.env.CARDEA_LIVE_ACCEPTANCE_TIMEOUT_MS) || 1_800_000,
    hookTimeout: 120_000,
  },
};
