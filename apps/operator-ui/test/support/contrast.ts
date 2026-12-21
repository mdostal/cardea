// WCAG 2 contrast from the style sheets themselves (PANT-2703): the colour tokens of `tokens.css` in light and dark,
// the declarations `base.css` gives a selector, and the ratio of two colours. happy-dom computes no styles from a
// sheet, so a test that renders a component asks here which colours its classes get.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Tests run from the repository root or from the workspace; under happy-dom `import.meta.url` is not a file.
const STYLES = [join(process.cwd(), 'apps/operator-ui/src/styles'), join(process.cwd(), 'src/styles')].find((dir) =>
  existsSync(join(dir, 'base.css')),
);
const styles = (file: string) => readFileSync(join(STYLES ?? 'src/styles', file), 'utf8');

export type Scheme = 'light' | 'dark';

/** Every block whose selector list holds `selector` exactly, as declarations, in source order (media blocks too). */
export function rulesFor(css: string, selector: string): Record<string, string>[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const found: Record<string, string>[] = [];
  for (const block of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = (block[1] ?? '').split(',').map((item) => item.trim().replace(/\s+/g, ' '));
    if (!selectors.includes(selector)) continue;
    const declarations = (block[2] ?? '')
      .split(';')
      .map((item) => item.split(':'))
      .filter((parts) => parts.length >= 2)
      .map(([name, ...value]) => [(name ?? '').trim(), value.join(':').trim()]);
    found.push(Object.fromEntries(declarations));
  }
  return found;
}

/** The declarations `base.css` gives `selector`, later blocks winning. */
export function declared(selector: string): Record<string, string> {
  return Object.assign({}, ...rulesFor(styles('base.css'), selector));
}

/** The colour tokens in force for a scheme: the light `:root`, with the dark one over it in dark. */
export function tokens(scheme: Scheme): Record<string, string> {
  const [light, dark] = rulesFor(styles('tokens.css'), ':root');
  return { ...light, ...(scheme === 'dark' ? dark : {}) };
}

/** A declared value with its `var(--name)` resolved against the tokens of a scheme. */
export function resolve(value: string | undefined, scheme: Scheme): string {
  const name = (value ?? '').match(/^var\((--[\w-]+)\)$/)?.[1];
  const colour = name ? tokens(scheme)[name] : value;
  if (!colour || !/^#[0-9a-f]{6}$/i.test(colour)) throw new Error(`not a colour: ${value}`);
  return colour;
}

function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const c = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The WCAG 2 contrast ratio of two colours, 1 to 21. */
export function ratio(a: string, b: string): number {
  const [high = 0, low = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}
