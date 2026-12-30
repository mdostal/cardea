// The conversations of `date-cases.ts` through the real gate (s46-dates, PANT-4343); in three files, to run side by side.
import { describe } from 'vitest';
import { EIGHTY } from './date-cases.js';
import { checked } from './date-cases-run.js';

describe('a whole conversation', () => checked(EIGHTY.filter((one) => !one.hold)));
