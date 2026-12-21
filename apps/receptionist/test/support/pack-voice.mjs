// PANT-2784. The fake server hands the fake worker the port of the test's loopback speech service.
// The test releases a room job only after redeeming the page and subscribing to the event stream.
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { createInterface } from 'node:readline';

if (process.argv[2] === 'server') {
  const config = process.argv[process.argv.indexOf('--config-body') + 1];
  const port = Number(/^port: (\d+)$/m.exec(config)[1]);
  createServer((_req, res) => res.end(process.argv[3])).listen(port, '127.0.0.1');
} else {
  const env = process.env;
  const server = env.LIVEKIT_URL.replace('ws:', 'http:');
  const port = Number(await (await fetch(server, { redirect: 'error' })).text());
  const speech = `http://127.0.0.1:${port}`;
  const { room, text } = await (await fetch(`${speech}/job`, { redirect: 'error' })).json();
  const socket = connect({ host: '127.0.0.1', port: Number(env.CARDEA_VOICE_LINK_PORT) });
  const send = (data) => socket.write(`${JSON.stringify(data)}\n`);
  send({ t: 'hello', key: env.CARDEA_VOICE_LINK_KEY, room });
  send({ t: 'turn', id: 0, text });
  let input = '';
  for await (const line of createInterface({ input: socket })) {
    const message = JSON.parse(line);
    if (message.t === 'chunk') input += message.text;
    if (message.t === 'turn_done') {
      const audio = await fetch(`${speech}/v1/audio/speech`, {
        method: 'POST',
        redirect: 'error',
        headers: { authorization: `Bearer ${env.OPENAI_API_KEY}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          input,
          voice: env.CARDEA_TTS_VOICE,
          model: env.CARDEA_TTS_MODEL,
          response_format: 'mp3',
        }),
      });
      if (!(await audio.arrayBuffer()).byteLength) throw new Error('missing speech');
      send({ t: 'first_audio', atMs: Date.now() });
    }
  }
}
