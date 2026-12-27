// Words a page keeps apart only by its style (PANT-3612): the reader sees no style, so a tag between two of them has to
// part them, and one inside a word must not.
import { expect, it } from 'vitest';
import { pageLines } from '../../src/knowledge/page-lines.js';

it.each([
  ['<li><span>Friday</span><span>9:00 to 17:00</span></li>', 'Friday 9:00 to 17:00'],
  ['<h1>Example <span>Technology</span><span>We fix bikes</span></h1>', 'Example Technology We fix bikes'],
  ['<p><b>W</b>elcome to the shop</p>', 'Welcome to the shop'],
  ['<p>$<b>1</b><span>500</span> a month</p>', '$1500 a month'],
  ['<p>H<sub>2</sub>O is water</p>', 'H2O is water'],
  ['<p>ExampleWorks <b>and</b> iPhone</p>', 'ExampleWorks and iPhone'],
])('%s', (html, line) => {
  expect(pageLines(html, 'html').map(({ text }) => text)).toEqual([line]);
});
