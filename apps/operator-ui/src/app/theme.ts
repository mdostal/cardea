// Light, dark or as the device says (PANT-3425). The design tokens carry both themes and switch on the device's
// setting; a choice made here overrides that by turning the dark rules on or off, so no colour is written twice.
export type Theme = 'device' | 'light' | 'dark';

export const THEME_KEY = 'cardea.ui.theme';
const DARK = /prefers-color-scheme:\s*dark/;
const MEDIA: Record<Exclude<Theme, 'device'>, string> = { light: 'not all', dark: 'all' };

/** The dark rules as they were read first, so a later choice finds them again. */
const own = new WeakMap<CSSMediaRule, string>();

export function savedTheme(): Theme {
  try {
    const saved = window.localStorage.getItem(THEME_KEY);
    return saved === 'light' || saved === 'dark' ? saved : 'device';
  } catch {
    return 'device';
  }
}

export function applyTheme(theme: Theme): void {
  for (const sheet of document.styleSheets) {
    for (const rule of sheet.cssRules) {
      if (!(rule instanceof CSSMediaRule)) continue;
      const first = own.get(rule) ?? rule.media.mediaText;
      if (!DARK.test(first)) continue;
      own.set(rule, first);
      rule.media.mediaText = theme === 'device' ? first : MEDIA[theme];
    }
  }
  document.documentElement.style.colorScheme = theme === 'device' ? '' : theme;
}

export function chooseTheme(theme: Theme): void {
  try {
    if (theme === 'device') window.localStorage.removeItem(THEME_KEY);
    else window.localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Storage refused (private mode): the choice lasts for this visit.
  }
  applyTheme(theme);
}
