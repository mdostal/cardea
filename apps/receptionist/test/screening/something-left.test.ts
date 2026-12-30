// PANT-4161: "I have kept your message" is only for a caller who left one.
import { expect, it } from 'vitest';
import { leftSomething } from '../../src/screening/something-left.js';

it.each([
  [['Hi, I would like to talk to Robin, please.', "It's a man."]],
  [['Hi, I would like to talk to Robin, please.', 'My name is Shari Moon.']],
  [['Hello?', 'Yes.']],
  [['Can you put me through to Robin Hale?', 'This is Dude Bro Man.']],
  [['Is Robin there?']],
  [["Yes, I'm Sam Okafor."]],
  [[]],
])('%j leaves nothing', (said) => {
  expect(leftSomething(said)).toBe(false);
});

it.each([
  [['I need a new shop sign']],
  [["I'm calling about the invoice."]],
  [['Hi, I would like to talk to Robin about the roof.']],
  [['Tell Robin the van is ready.']],
  [['Can I speak to Robin? The delivery is late again.']],
  [['Call me on 555 010 0123.']],
  [['robin@example.com']],
])('%j leaves something', (said) => {
  expect(leftSomething(said)).toBe(true);
});
