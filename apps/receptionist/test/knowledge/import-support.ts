// Builds knowledge import files (YAML, version 1) for the import tests (M5.26, M5.27).

export interface FileEntry {
  id: string;
  kind: string;
  title: string;
  body: string;
  tags?: string[];
  public?: boolean;
}

/** `count` private FAQ entries, ids `faq-1` .. `faq-<count>`. */
export function faqEntries(count: number): FileEntry[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `faq-${index + 1}`,
    kind: 'faq',
    title: `Question ${index + 1}`,
    body: `Answer number ${index + 1}.`,
    tags: ['general'],
  }));
}

/** Serialises entries as an import file; JSON is valid YAML and keeps the text exact. */
export function importYaml(entries: readonly unknown[]): string {
  return `version: 1\nentries:\n${entries.map((entry) => `  - ${JSON.stringify(entry)}`).join('\n')}\n`;
}
