// Phone agent conformance runner (s28-phone-agent): Retell and Plivo against their fake servers, and a scripted
// adapter, with the same core in src/phone-agent/ between them.
import { describe, expect, it } from 'vitest';
import { phoneAgentConformance } from './phone-agent.suite.js';
import { subject as plivo } from './phone-agents/plivo.js';
import { subject as retell } from './phone-agents/retell.js';
import { subject as scripted } from './phone-agents/scripted.js';

for (const subject of [retell, plivo, scripted]) {
  phoneAgentConformance(subject, { describe, it, expect });
}
