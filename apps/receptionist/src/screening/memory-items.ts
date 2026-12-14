// How what is remembered about a caller is named in the model's context (m6-what-may-be-said). The fixed
// rules (rules-text.ts) speak of these two kinds of item by their first words, so every place that puts one
// there uses these. An item is data of origin `memory`, never rules, and belongs to one caller the carrier
// vouched for: the memory adapter hands out nothing for anybody else.

/** What an item starts with that holds what is known about the caller: the note of the last call, or the card. */
export const ABOUT_CALLER = 'about this caller';

/** What an item starts with that holds one earlier conversation; a day and a colon follow. */
export const EARLIER_CONVERSATION = 'earlier conversation with this caller,';

/** One earlier conversation, or a part of it, as the model is given it. `day` is `YYYY-MM-DD`. */
export function earlierConversationItem(day: string, text: string): string {
  return `${EARLIER_CONVERSATION} ${day}: ${text}`;
}
