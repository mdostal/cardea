import YAML from 'yaml';

// Record only the configured model, never the answers file or the key path.
export function benchModel(lines) {
  const answers = YAML.parse(lines.join('\n'));
  const field = `${answers['adapters.llm']}.model`;
  return answers[field] === 'other' ? answers[`${field}_other`] : (answers[field] ?? null);
}
