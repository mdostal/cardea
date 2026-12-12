// Shared screening fixtures: placeholder names and the fictional UK drama number range.
import { parseScreeningConfig, type ScreeningSetup } from '../../src/screening/index.js';

export const FICTIONAL_NUMBER = '+44 20 7946 0123';
export const FICTIONAL_E164 = '+442079460123';

export const baseInput = () => ({
  receptionistName: 'Example Studio',
  operatorSegments: ['Small design agencies', 'Independent publishers'],
  fitCriteria: ['Has a project starting within three months'],
  questions: [
    { id: 'name', ask: 'May I have your name?', required: true },
    { id: 'company', ask: 'Which company are you with?', required: true },
    { id: 'reason', ask: 'What is the call about?', required: false },
  ],
  forwardTargets: [{ id: 'studio-desk', label: 'Studio desk', e164: FICTIONAL_NUMBER }],
});

export const baseConfig = (): ScreeningSetup => parseScreeningConfig(baseInput());
