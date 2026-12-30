# Accessibility limits: cast picker

Target WCAG 2.2 AA. Written by the ui-designer in the specialist's place.

- **Structure**: `h2` "Who it looks like", then a `ul` with one `button` per `li`. "From your library" is an `h3` with its own list.
- **Chosen**: `aria-pressed="true"` on one button, false on the rest. Not a radio group: arrow keys would save a face at every step.
- **Name**: button name is the look's name only. The description is linked with `aria-describedby`; the picture inside has `alt=""`, so nothing is read twice.
- **Keyboard**: Tab goes through the tiles in reading order; Enter or Space chooses. A "Skip the faces" link before the grid shows on focus. Focus stays on the tile after choosing, saving, fetching and failing. "Undo" puts focus on the tile that is chosen again.
- **Focus ring**: the page's 3 px ring with 2 px offset, outside the chosen border, never cut off by the tile.
- **Speech**: the status line is one polite live region (`role="status"`). Fetch progress is a `progressbar` with a label and is spoken at the start, at half and at the end only. Failures use the same region; no alert steals focus.
- **Moving tile**: `role="img"` with the look's description. State buttons carry `aria-pressed`; the state is also a word in the name bar. Mouth shapes are never announced.
- **Sound**: nothing plays without a press. "Hear and see it" becomes "Stop" while it plays, and the spoken line is on the page as text.
- **Contrast**: chosen border #14595C on white 8.0:1, #6CC0BE on #182125 7.7:1. The normal border #D8D3C8 is only 1.5:1, so name and picture must show the button by themselves. Text goes under pictures, never on them; in the name bar it has its own solid ground, 4.5:1 or more.
- **Not colour alone**: chosen is border, tick and the words "In use". High-contrast mode keeps the border (`outline` or a real border, not a shadow).
- **Size**: tiles far above 44x44; all small buttons at least 44 high at phone width, 8 apart.
- **Zoom**: 200 % text gives one column; at 320 CSS px no sideways scroll and no cut names. Long assistant names wrap in the page and shorten only in the name bar.
- **People**: descriptions say what is seen, not origin, religion or age. Corin is "person", and "they" in any sentence. The hearing aid is named as plainly as the glasses.
- **Outside text**: names from the library are text, never HTML.
- **Test**: axe in both themes, one keyboard walk, one screen-reader walk, 390 and 320 wide, forced colours.
