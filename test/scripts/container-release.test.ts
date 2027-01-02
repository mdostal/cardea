// The published container image (PANT-5039): scripts/container-image.mjs is the one place that names it, and
// compose.yaml and the README carry that name with the release version; the compose file runs the image the
// hardened way; scripts/container-release.mjs builds both processors and pushes only when asked.
import { generateKeyPairSync, sign, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { IMAGE, PLATFORMS } from '../../scripts/container-image.mjs';
import { buildArgs, imageLine, labels, tagVersion } from '../../scripts/container-release.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const version = (JSON.parse(read('package.json')) as { version: string }).version;
const composeText = read('compose.yaml');
const compose = parse(composeText, { merge: true }) as {
  services: Record<string, Record<string, unknown>>;
  volumes: Record<string, unknown>;
};
const readme = read('README.md');
const DIGEST = `sha256:${'ab'.repeat(32)}`;

/** Every registry image a text names, without its tag or digest. */
const imagesIn = (text: string) => [...text.matchAll(/\bghcr\.io\/[a-z0-9._/-]+/g)].map(([name]) => name);

describe('the image name is kept in one place', () => {
  it('names an image on a registry, built for amd64 and arm64', () => {
    expect(IMAGE).toMatch(/^[a-z0-9.-]+\/[a-z0-9._/-]+$/);
    expect(PLATFORMS).toEqual(['linux/amd64', 'linux/arm64']);
  });

  it('compose.yaml runs that image at the release version', () => {
    for (const service of Object.values(compose.services)) expect(service.image).toBe(`${IMAGE}:${version}`);
    expect(imagesIn(composeText).every((name) => name === IMAGE)).toBe(true);
  });

  it('the README names that image, and the release version wherever it gives a tag', () => {
    expect(readme).toContain(`${IMAGE}:${version}`);
    expect(imagesIn(readme).length).toBeGreaterThan(0);
    expect(imagesIn(readme).every((name) => name === IMAGE)).toBe(true);
    const tags = [...readme.matchAll(/\bghcr\.io\/[a-z0-9._/-]+:([\w.<>-]*[\w>])/g)].map(([, tag]) => tag);
    expect(tags.every((tag) => tag === version || tag === '<version>')).toBe(true);
  });
});

describe('compose.yaml', () => {
  const { setup, cardea } = compose.services as Record<string, Record<string, unknown>>;

  it('sets the volume up once, then starts the service after it', () => {
    expect(Object.keys(compose.services).sort()).toEqual(['cardea', 'setup']);
    expect((setup?.command as string[] | undefined)?.[0]).toBe('init');
    expect(setup?.command).toContain('--yes');
    expect(setup?.command).toContain('--no-record-audio');
    expect(cardea?.command).toBeUndefined(); // the image's default command, `start`
    expect(cardea?.depends_on).toEqual({ setup: { condition: 'service_completed_successfully' } });
    expect(Object.keys(compose.volumes)).toEqual(['cardea-data']);
  });

  it.each(['setup', 'cardea'])('runs %s hardened, as the README documents', (name) => {
    const service = compose.services[name] as Record<string, unknown>;
    expect(service.read_only).toBe(true);
    expect(service.tmpfs).toEqual(['/tmp']);
    expect(service.cap_drop).toEqual(['ALL']);
    expect(service.security_opt).toEqual(['no-new-privileges:true']);
    expect(service.volumes).toEqual(['cardea-data:/data']);
    expect(service.privileged).toBeUndefined();
    expect(service.user).toBeUndefined(); // the image's own user, 10001
  });

  it("publishes only the operator port, to the host's loopback", () => {
    expect(setup?.ports).toBeUndefined();
    expect(cardea?.ports).toEqual(['127.0.0.1:8752:8752']);
  });
});

describe('scripts/container-release.mjs', () => {
  it('reads the version from a release tag only', () => {
    expect(tagVersion('v0.1.3')).toBe('0.1.3');
    expect(tagVersion('v1.2.3-rc.1')).toBe('1.2.3-rc.1');
    for (const tag of ['0.1.3', 'v0.1', 'dev', 'v0.1.3; rm -rf /', '']) expect(tagVersion(tag)).toBeUndefined();
  });

  it('signs one line naming the image by digest, which the public key verifies', () => {
    const line = imageLine('0.1.3', DIGEST);
    expect(line).toBe(`cardea image 0.1.3 ${IMAGE}@${DIGEST}\n`);
    expect(() => imageLine('0.1.3', 'sha256:short')).toThrow(/not a sha256 digest/);
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const signature = sign(null, Buffer.from(line), privateKey);
    expect(verify(null, Buffer.from(line), publicKey, signature)).toBe(true);
    expect(verify(null, Buffer.from(line.replace('0.1.3', '0.1.4')), publicKey, signature)).toBe(false);
  });

  it('labels the image with the release version', () => {
    const set = labels({ version: '0.1.3', revision: 'abc', created: '2027-01-01T00:00:00.000Z' });
    expect(set['org.opencontainers.image.version']).toBe('0.1.3');
    expect(set['org.opencontainers.image.revision']).toBe('abc');
    expect(set['org.opencontainers.image.source']).toBeUndefined();
  });

  const common = {
    version: '0.1.3',
    context: '/ctx',
    metadataFile: '/work/metadata.json',
    out: '/out',
    labelSet: { 'org.opencontainers.image.version': '0.1.3' },
  };

  it('without --push builds both processors into a local OCI file and sends nothing anywhere', () => {
    const args = buildArgs({ ...common, push: false });
    expect(args.slice(0, 4)).toEqual(['buildx', 'build', '--platform', 'linux/amd64,linux/arm64']);
    expect(args).not.toContain('--push');
    expect(args).not.toContain('--tag');
    expect(args.join(' ')).not.toContain(IMAGE);
    expect(args).toContain('type=oci,dest=/out/cardea-image-0.1.3.oci.tar');
    expect(args).toContain('org.opencontainers.image.version=0.1.3');
    expect(args.at(-1)).toBe('/ctx');
  });

  it('with --push tags the release version, and latest only when asked', () => {
    const pushed = buildArgs({ ...common, push: true });
    expect(pushed).toContain('--push');
    expect(pushed.filter((_, i) => pushed[i - 1] === '--tag')).toEqual([`${IMAGE}:0.1.3`]);
    const latest = buildArgs({ ...common, push: true, latest: true });
    expect(latest.filter((_, i) => latest[i - 1] === '--tag')).toEqual([`${IMAGE}:0.1.3`, `${IMAGE}:latest`]);
  });
});
