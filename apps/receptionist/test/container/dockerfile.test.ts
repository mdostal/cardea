// B3.12 and B3.20 (f3-dockerfile): a text lint of the Dockerfile, .dockerignore and the README's
// container section. It parses the files line by line and needs no container engine and no network;
// the engine-dependent proof (B3.13) is scripts/container-check in the next story.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const repoRoot = new URL('../../../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, repoRoot), 'utf8');

interface Instruction {
  keyword: string;
  args: string;
}

/** Dockerfile instructions with comments dropped and `\` continuation lines joined. */
function parse(text: string): Instruction[] {
  const logical: string[] = [];
  let current = '';
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('#')) continue;
    if (line.endsWith('\\')) {
      current += `${line.slice(0, -1).trimEnd()} `;
      continue;
    }
    current += line;
    if (current.trim() !== '') logical.push(current.trim());
    current = '';
  }
  return logical.map((line) => {
    const match = /^(\S+)\s*(.*)$/.exec(line) as RegExpExecArray;
    return { keyword: (match[1] ?? '').toUpperCase(), args: match[2] ?? '' };
  });
}

/** The instructions of each stage, split at every FROM (the FROM itself opens the stage). */
function stages(instructions: Instruction[]): Instruction[][] {
  const out: Instruction[][] = [];
  for (const instruction of instructions) {
    if (instruction.keyword === 'FROM') out.push([]);
    out.at(-1)?.push(instruction);
  }
  return out;
}

/** `.dockerignore` patterns, comments and blank lines dropped. */
function ignorePatterns(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
}

const SECRET_NAME = /token|secret|key|pass|credential/i;

/**
 * Everything the build context may hold, reviewed by hand. `.dockerignore` is an allow list: it shuts
 * everything out and lets these paths back in, so it names no file it keeps out. A new path here is a new
 * thing inside the image's build and must be read before it is added.
 */
const CONTEXT = [
  'package.json',
  'package-lock.json',
  'tsconfig.base.json',
  'AGENTS.md',
  'llms.txt',
  'skills',
  'scripts/copy-assets.mjs',
  'scripts/scan-rules.mjs',
  'scripts/scrub-host-paths.mjs',
  'packages/conversation/package.json',
  'packages/conversation/tsconfig.json',
  'packages/conversation/src',
  'apps/receptionist/package.json',
  'apps/receptionist/tsconfig.json',
  'apps/receptionist/src',
  'apps/operator-ui/package.json',
  'apps/operator-ui/tsconfig.json',
  'apps/operator-ui/vite.config.ts',
  'apps/operator-ui/index.html',
  'apps/operator-ui/panel.html',
  'apps/operator-ui/public',
  'apps/operator-ui/src',
  'release-files.sha256',
];
const bare = (path: string) => path.replace(/^!/, '').replace(/\/+$/, '');

/** COPY and ADD sources that are outside the allow list, given the instructions of a Dockerfile. */
function outsideContext(instructions: Instruction[], allowed: string[]): string[] {
  const fromContext = instructions.filter(({ args }) => !/^(--\S+\s+)*--from=/.test(args));
  return copySources(fromContext)
    .map(bare)
    .filter((source) => !allowed.includes(source));
}

/** Names declared by ARG and ENV (`ENV A=1 B=2`, the legacy `ENV A 1`, `ARG A`, `ARG A=1`). */
function declaredNames(instructions: Instruction[]): string[] {
  return instructions.flatMap(({ keyword, args }) => {
    if (keyword === 'ARG') return [args.split('=')[0] ?? ''];
    if (keyword !== 'ENV') return [];
    if (!/^\S+=/.test(args)) return [args.split(/\s+/)[0] ?? ''];
    return [...args.matchAll(/(?:^|\s)([A-Za-z_][A-Za-z0-9_]*)=/g)].map((m) => m[1] ?? '');
  });
}

/** Source paths of COPY and ADD, flags dropped, both the shell and the JSON form. */
function copySources(instructions: Instruction[]): string[] {
  return instructions
    .filter(({ keyword }) => keyword === 'COPY' || keyword === 'ADD')
    .flatMap(({ args }) => {
      const rest = args.replace(/^(--\S+\s+)*/, '');
      const words = rest.startsWith('[') ? (JSON.parse(rest) as string[]) : rest.split(/\s+/);
      return words.slice(0, -1);
    });
}

/** Port mappings given to `-p` or `--publish` anywhere in a text. */
function publishedPorts(text: string): string[] {
  return [...text.matchAll(/(?:^|[\s`])(?:-p|--publish)(?:\s+|=)([\w.:[\]]*\d+:\d+)/g)].map((m) => m[1] ?? '');
}

const dockerfile = parse(read('Dockerfile'));
const dockerignore = ignorePatterns(read('.dockerignore'));
const readme = read('README.md');
const byStage = stages(dockerfile);
const runtime = byStage.at(-1) ?? [];
const npmCi = dockerfile.filter(({ keyword, args }) => keyword === 'RUN' && /\bnpm ci\b/.test(args));
const runtimeNpmCi = runtime.filter(({ keyword, args }) => keyword === 'RUN' && /\bnpm ci\b/.test(args));
const of = (stage: Instruction[], keyword: string) => stage.filter((i) => i.keyword === keyword);

describe('Dockerfile lint (B3.12)', () => {
  it('pins every base image by digest', () => {
    const aliases = new Set(of(dockerfile, 'FROM').map(({ args }) => /\sAS\s+(\S+)/i.exec(args)?.[1] ?? ''));
    const bases = of(dockerfile, 'FROM')
      .map(({ args }) => args.split(/\s+/).find((word) => !word.startsWith('--')) ?? '')
      .filter((image) => !aliases.has(image));
    expect(bases.length).toBeGreaterThan(0);
    for (const image of bases) expect(image).toMatch(/^node:24-slim@sha256:[0-9a-f]{64}$/);
  });

  it('is multi-stage', () => {
    expect(of(dockerfile, 'FROM').length).toBeGreaterThan(1);
  });

  it('runs every npm ci with --ignore-scripts, in the build and the runtime stage', () => {
    expect(npmCi.length).toBeGreaterThanOrEqual(2);
    for (const { args } of npmCi) expect(args).toContain('--ignore-scripts');
    expect(byStage[0]?.some(({ keyword, args }) => keyword === 'RUN' && /\bnpm run build\b/.test(args))).toBe(true);
  });

  it('runs npm ci --omit=dev in the runtime stage', () => {
    expect(runtimeNpmCi).toHaveLength(1);
    expect(runtimeNpmCi[0]?.args).toMatch(/--omit=dev\b/);
    expect(runtimeNpmCi[0]?.args).toContain('--ignore-scripts');
  });

  it('builds the operator page and the runtime stage serves it from apps/operator-ui/dist (PANT-5039)', () => {
    const build = byStage[0] ?? [];
    expect(build.some(({ keyword, args }) => keyword === 'RUN' && /\bvite build\b/.test(args))).toBe(true);
    // The token step reads .pHive, which is never in the build context.
    expect(build.filter(({ args }) => /tokens\.mjs|npm run build --workspace @cardea\/operator-ui/.test(args))).toEqual(
      [],
    );
    expect(of(runtime, 'COPY').map(({ args }) => args)).toContain(
      '--from=build /app/apps/operator-ui/dist apps/operator-ui/dist',
    );
  });

  it('runs as a numeric user that is not root', () => {
    const users = of(runtime, 'USER');
    expect(users.length).toBeGreaterThan(0);
    const user = users.at(-1)?.args ?? '';
    expect(user).toMatch(/^\d+(:\d+)?$/);
    for (const id of user.split(':')) expect(Number(id)).not.toBe(0);
  });

  it('has a HEALTHCHECK that uses node and fetch', () => {
    const checks = of(runtime, 'HEALTHCHECK');
    expect(checks).toHaveLength(1);
    expect(checks[0]?.args).toMatch(/\bnode\b/);
    expect(checks[0]?.args).toMatch(/\bfetch\(/);
    expect(checks[0]?.args).not.toMatch(/\b(curl|wget)\b/);
  });

  it('dockerignore is an allow list: everything is shut out, then only the reviewed paths come back in', () => {
    expect(dockerignore[0]).toBe('*');
    const rest = dockerignore.slice(1);
    // Every other line lets one path back in; none names a file to keep out.
    for (const pattern of rest) expect(pattern).toMatch(/^![\w./-]+$/);
    expect(rest.map(bare)).toEqual(CONTEXT);
  });

  it('every path let back in is copied by the Dockerfile, and nothing else is copied from the context', () => {
    const copied = new Set(copySources(dockerfile.filter(({ args }) => !args.includes('--from='))).map(bare));
    for (const path of CONTEXT) expect(copied, path).toContain(path);
    expect(outsideContext(dockerfile, CONTEXT)).toEqual([]);
  });

  it('runs cardea start from a /data home, listening on every address inside, with no EXPOSE', () => {
    const env = of(runtime, 'ENV')
      .map(({ args }) => args)
      .join(' ');
    expect(env).toMatch(/\bCARDEA_HOME=\/data\b/);
    expect(env).toMatch(/\bCARDEA_HOST=0\.0\.0\.0\b/);
    expect(env).toMatch(/\bCARDEA_IN_CONTAINER=1\b/);
    expect(env).toMatch(/\bTMPDIR=\/tmp\b/);
    expect(env).toMatch(/\bPATH=\/app\/node_modules\/\.bin:/);
    expect(of(runtime, 'VOLUME').map(({ args }) => args)).toEqual([expect.stringMatching(/\/data\b/)]);
    expect(of(runtime, 'ENTRYPOINT').map(({ args }) => args)).toEqual(['["cardea"]']);
    expect(of(runtime, 'CMD').map(({ args }) => args)).toEqual(['["start"]']);
    expect(of(dockerfile, 'EXPOSE')).toEqual([]);
  });
});

describe('Dockerfile secrets and publishing (B3.20)', () => {
  it('no secret-shaped ARG or ENV', () => {
    const names = declaredNames(dockerfile);
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter((name) => SECRET_NAME.test(name))).toEqual([]);
  });

  it('no COPY of a secret', () => {
    const sources = copySources(dockerfile);
    expect(sources.length).toBeGreaterThan(0);
    // Only reviewed paths are copied, so a secrets file, a database or a key can never be named here.
    expect(outsideContext(dockerfile, CONTEXT)).toEqual([]);
    // Copying the whole context would make the image depend on .dockerignore alone.
    expect(sources.filter((source) => source === '.' || source === './')).toEqual([]);
  });

  it('README publishes only to loopback', () => {
    const ports = publishedPorts(readme);
    expect(ports.length).toBeGreaterThan(0);
    for (const port of ports) expect(port).toBe('127.0.0.1:8752:8752');
    expect(readme).toContain('-p 127.0.0.1:8752:8752');
  });

  it('the rules catch a planted violation', () => {
    const bad = parse(
      [
        'FROM node:24-slim AS build',
        'ARG NPM_TOKEN',
        'ENV API_KEY=x OTHER=1',
        'ENV DB_PASSWORD hunter2',
        'COPY package.json notes.txt private/ ./',
        'COPY --chown=1:1 ["certs/server.crt", "/app/"]',
        'COPY --from=build /app/anything anything',
        'RUN npm ci \\',
        '  && npm run build',
      ].join('\n'),
    );
    expect(declaredNames(bad)).toEqual(['NPM_TOKEN', 'API_KEY', 'OTHER', 'DB_PASSWORD']);
    expect(declaredNames(bad).filter((name) => SECRET_NAME.test(name))).toHaveLength(3);
    // A path that is not in the reviewed list is refused whatever it is called; a copy from a build stage is not.
    expect(outsideContext(bad, CONTEXT)).toEqual(['notes.txt', 'private', 'certs/server.crt']);
    expect(bad.at(-1)).toEqual({ keyword: 'RUN', args: 'npm ci && npm run build' });
    expect(publishedPorts('docker run -p 8752:8752 x\ndocker run --publish=0.0.0.0:1:1 x\nmkdir -p a/b')).toEqual([
      '8752:8752',
      '0.0.0.0:1:1',
    ]);
  });
});
