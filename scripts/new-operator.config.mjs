// Run only after the README block has built the clean clone.
export default {
  test: {
    include: ['apps/receptionist/test/e2e/new-operator.ts'],
    maxWorkers: 1,
    testTimeout: 240_000,
  },
};
