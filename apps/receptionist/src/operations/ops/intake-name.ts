// Meetings and intake share the name validator without loading each other's operation handlers.
import { z } from 'zod';
import { INTAKE_NAME, INTAKE_NAME_RULE } from '../../intake/store.js';

export const intakeNameField = z.string().regex(INTAKE_NAME, INTAKE_NAME_RULE);
