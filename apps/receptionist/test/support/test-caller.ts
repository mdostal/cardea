// Run from the checkout only. The signed fixture webhook is the sole source of assurance.
import { randomUUID } from 'node:crypto';
import { readTestPack, testHomeProblem } from '../../src/testing/pack.js';
import { FakeCarrier } from './fake-carrier.js';
import { loopbackTransport, waitFor } from './fake-carrier-net.js';

async function main() {
  const [voiceUrl, to, line, ...extra] = process.argv.slice(2);
  const { CARDEA_HOME, CARDEA_TEST_PACK, CARDEA_PUBLIC_PORT } = process.env;
  const problem = testHomeProblem(CARDEA_HOME);
  if (problem) throw new Error(problem);
  if (!CARDEA_TEST_PACK) throw new Error('Set CARDEA_TEST_PACK to the running test install’s pack.');
  const { carrier, publicUrl } = readTestPack(CARDEA_TEST_PACK);
  if (!carrier || !publicUrl) throw new Error('The pack needs a fake carrier and publicUrl.');
  const port = Number(CARDEA_PUBLIC_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Set CARDEA_PUBLIC_PORT.');
  const routeId = voiceUrl?.match(/\/hooks\/([a-zA-Z0-9_-]+)\/voice$/)?.[1];
  if (!routeId || voiceUrl !== `${publicUrl}/hooks/${routeId}/voice` || !to || !line?.trim() || extra.length) {
    throw new Error('Usage: npm run test-caller -- <pack voice URL> <destination number> "<caller line>"');
  }

  const transport = loopbackTransport(`http://127.0.0.1:${port}`);
  try {
    const phone = new FakeCarrier({ transport, publicUrl, routeId });
    // The fixture's sequential IDs restart in each process.
    const call = await phone.call({ to, stirVerstat: 'TN-Validation-Passed-A', extra: { CallSid: randomUUID() } });
    if (call.answer.status !== 200) throw new Error(`Voice webhook returned ${call.answer.status}`);
    const relay = await call.connect();
    try {
      relay.say(line);
      await waitFor(() => relay.spoken().length > 0, 20000);
      console.log(JSON.stringify({ reply: relay.spoken().join(' ') }));
    } finally {
      await call.hangUp();
    }
  } finally {
    transport.close();
  }
}

const deadline = setTimeout(() => {
  console.error('Test call timed out.');
  process.exit(1);
}, 45000);
main()
  .catch((error: Error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(() => clearTimeout(deadline));
