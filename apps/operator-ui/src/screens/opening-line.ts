// The meeting opening line as the receptionist says it (`apps/receptionist/src/meetings/behaviour/lines.ts`),
// for the preview on the Characters screen (PANT-3380). A contract test keeps these in step with the server.
import { fillAnswersFor, spokenName } from '../app/whom';

/** The default opening line template (`meetings.opening_line` is `default`). */
export const DEFAULT_MEETING_OPENING_LINE = 'Hello, this is {name} with {answers_for}.';

/** The default line when the name is only the company's: the company is said once (PANT-3285). */
const NAMELESS_OPENING_LINE = 'Hello, this is the assistant for {answers_for}.';

const tidy = (name: string): string => name.replace(/\s+/g, ' ').trim().toLowerCase();

/** The opening line from the `meetings.opening_line` setting, said by `name` for `answersFor`. */
export function openingLine(setting: unknown, name: string, brand: string): string {
  const answersFor = spokenName(brand);
  const template = typeof setting === 'string' && setting !== 'default' ? setting : DEFAULT_MEETING_OPENING_LINE;
  const line =
    template === DEFAULT_MEETING_OPENING_LINE && tidy(name) === tidy(answersFor) ? NAMELESS_OPENING_LINE : template;
  return fillAnswersFor(line, answersFor).replaceAll('{name}', name).replaceAll('{receptionistName}', name);
}
