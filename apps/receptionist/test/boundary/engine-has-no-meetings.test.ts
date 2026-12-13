// J3.09 — the engine gains nothing.
// Given this story's diff, When the boundary test compares `packages/conversation` with its state
// before this epic, Then no file there changed for a meeting and the package's exports are the
// same; the existing feature name `can_join_meeting` and capability id `calendar` stay as they are.
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ChannelFeature } from '@cardea/conversation';
import * as conversation from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { CAPABILITY_IDS } from '../../src/capabilities.js';

const CONVERSATION_SRC = resolve(import.meta.dirname, '../../../../packages/conversation/src');

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectTsFiles(full));
    else if (entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

describe('boundary: conversation engine has no meetings (J3.09)', () => {
  it('the engine gains nothing', () => {
    // Existing feature name `can_join_meeting` and capability id `calendar` stay as they are.
    const feature: ChannelFeature = 'can_join_meeting';
    expect(feature).toBe('can_join_meeting');
    expect(CAPABILITY_IDS).toContain('calendar');

    // No export of @cardea/conversation mentions a meeting.
    const exportNames = Object.keys(conversation);
    expect(exportNames.filter((name) => /meeting/i.test(name))).toEqual([]);

    // No source file in packages/conversation/src references meeting types or concepts.
    const files = collectTsFiles(CONVERSATION_SRC);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      expect(content, `${file} must not reference meeting joiner or meeting runner`).not.toMatch(
        /\b(MeetingJoiner|MeetingMedia|MeetingJoinTarget|createMeetingRunner|meeting\.state)\b/,
      );
    }
  });
});
