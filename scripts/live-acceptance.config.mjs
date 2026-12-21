// scripts/live-acceptance runs only this file; the default suite never picks it up (it is not a .test.ts).
export default {
  test: {
    include: ['apps/receptionist/test/live-acceptance/run.ts'],
    maxWorkers: 1,
    // A live run waits on real calls; a fake one on loopback is done in well under a minute.
    testTimeout: Number(process.env.CARDEA_LIVE_ACCEPTANCE_TIMEOUT_MS) || 900_000,
    hookTimeout: 120_000,
  },
};
