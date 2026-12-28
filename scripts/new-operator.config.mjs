// Run only after the README block has built the clean clone.
export default {
  test: {
    include: ['apps/receptionist/test/e2e/new-operator.ts'],
    maxWorkers: 1,
    // A loaded machine can set CARDEA_NEW_OPERATOR_TEST_TIMEOUT_MS; scripts/new-operator passes it in.
    testTimeout: Number(process.env.CARDEA_NEW_OPERATOR_TEST_TIMEOUT_MS) || 240_000,
  },
};
