// `cardea demo` (PANT-3399): serves the browser demo on this machine and prints its address. It owns
// the process like `start` and touches no instance, so it is not an operation and has no API or MCP
// form; it is listed in operations/exclusions.ts.
import { type DemoServer, serveDemo } from '../../control/ui/demo.js';

export interface DemoIo {
  write(text: string): void;
  /** Starts the server; tests pass their own build. */
  serve?: typeof serveDemo;
}

export async function runDemo(opts: { port?: string }, io: DemoIo): Promise<DemoServer> {
  const port = opts.port === undefined ? 0 : Number(opts.port);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error(`Not a port: ${opts.port}`);
  const demo = await (io.serve ?? serveDemo)({ port });
  io.write(
    `The Cardea demo is at ${demo.url}\n` +
      'Open it in your browser. It is a demo: example data and scripted replies; nothing is set up and no key is needed.\n' +
      'To set up your own, run `cardea setup browser`.\n' +
      'Keep this window open while you try it. Ctrl-C stops the demo.\n',
  );
  return demo;
}
