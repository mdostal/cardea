// @vitest-environment node
// UI.87: the web manifest in the built app, and the links to it and the icons in index.html.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../support/build';

interface Icon {
  src: string;
  sizes: string;
  type: string;
  purpose: string;
}

let dist = '';

beforeAll(async () => {
  dist = await buildApp();
}, 120_000);

describe('UI.87 web manifest', () => {
  it('manifest is complete', () => {
    const manifest = JSON.parse(readFileSync(join(dist, 'manifest.webmanifest'), 'utf8'));
    expect(manifest).toMatchObject({
      name: 'Cardea',
      short_name: 'Cardea',
      start_url: '/ui/',
      scope: '/ui/',
      display: 'standalone',
      theme_color: '#14595C',
      background_color: '#FAF8F4',
    });

    const icons = manifest.icons as Icon[];
    const find = (sizes: string, purpose: string) => icons.find((i) => i.sizes === sizes && i.purpose === purpose);
    expect(find('192x192', 'any')?.src).toBe('icon-192.png');
    expect(find('512x512', 'any')?.src).toBe('icon-512.png');
    expect(find('512x512', 'maskable')?.src).toBe('icon-maskable-512.png');
    for (const icon of icons) {
      expect(icon.type).toBe('image/png');
      expect(existsSync(join(dist, icon.src)), `${icon.src} is in dist`).toBe(true);
    }

    const html = readFileSync(join(dist, 'index.html'), 'utf8');
    expect(html).toContain('<link rel="manifest" href="./manifest.webmanifest" />');
    expect(html).toContain('<meta name="theme-color" content="#14595C" />');
    expect(html).toContain('<link rel="icon" href="./favicon.svg" type="image/svg+xml" />');
    expect(html).toContain('<link rel="apple-touch-icon" href="./apple-touch-icon.png" />');
    for (const [, href] of html.matchAll(/<link rel="(?:icon|apple-touch-icon|manifest)" href="\.\/([^"]+)"/g)) {
      expect(existsSync(join(dist, href as string)), `${href} is in dist`).toBe(true);
    }
  });
});
