// Where a provider WebSocket goes (PANT-2788). Without the test pack a socket address is used as written.
// With it, the pack installs a rewrite: a socket to a host the pack maps goes to that host's loopback
// fake (wss becomes ws), a socket on this machine is left alone, and any other address is refused, the
// same rule `packFetch` applies to fetch. Kept apart from `pack.ts` so an adapter can import it without
// pulling in the adapter registry.

let rewrite: ((url: URL) => URL | undefined) | undefined;

/** Installs the pack's rewrite for the life of the process. */
export function setSocketRewrite(next: (url: URL) => URL | undefined): void {
  rewrite = next;
}

/** The address to open a provider socket at: `url` itself, or the pack's loopback replacement. */
export function socketUrl(url: string): string {
  if (rewrite === undefined) return url;
  const target = rewrite(new URL(url));
  if (target === undefined) throw new Error(`CARDEA_TEST_PACK: refused a socket to ${new URL(url).host}`);
  return target.href;
}
