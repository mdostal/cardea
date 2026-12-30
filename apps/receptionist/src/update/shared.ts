import { createHash, createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { core as bundled, type SharedCore } from '../../../../shared-updater/runtime.js';
import { type ReleaseSource, releaseFiles, UpdateSourceError } from './source.js';

// The release builder ships this module inside the authenticated Cardea archive.
// Never import from the data directory or from a URL supplied by the manifest.
export function sharedSource(
  root: string,
  home: string,
  installed: string,
  get: typeof fetch = fetch,
  core: SharedCore | null = bundled,
): ReleaseSource {
  return {
    label: 'github:mdostal/cardea',
    async latest() {
      if (!core)
        throw new UpdateSourceError(
          'This source build lacks the shared updater. Install a compiled release to check for updates.',
        );
      const config = JSON.parse(readFileSync(join(root, 'update.config.json'), 'utf8'));
      const key = createPublicKey(readFileSync(join(root, config.key)));
      const enabled = () => core.updatesOn(home);
      async function read(name: string) {
        if (!enabled()) throw new UpdateSourceError('Updates are disabled in settings.json');
        const response = await get(new URL(name, config.release.address), { signal: AbortSignal.timeout(60000) });
        if (!response.ok) throw new UpdateSourceError(`Cannot fetch ${name} (HTTP ${response.status})`);
        return Buffer.from(await response.arrayBuffer());
      }
      const bytes = await read('release.json');
      const sig = await read('release.json.sig');
      const manifest = core.verifyManifest(bytes, sig.toString(), key, 'mdostal/cardea');
      const offer = core.judge(manifest, installed);
      const { version } = manifest;
      const files = releaseFiles(version);
      const details = offer
        ? {
            summary: offer.summary,
            kind: offer.kind,
            warnings: [
              ...offer.breaks.map((b) => b.plain),
              ...offer.skippedBreaking.map((v) => `Includes breaking release ${v}.`),
            ],
            ...(offer.kind === 'breaking' || !offer.guarded
              ? { confirmation: createHash('sha256').update(bytes).digest('hex') }
              : {}),
          }
        : undefined;
      return {
        version,
        enabled,
        ...(details ? { details } : {}),
        async download() {
          const archive = await read(files.archive);
          core.checkFile(manifest, files.archive, archive);
          return { archive, signature: await read(files.signature) };
        },
      };
    },
  };
}
