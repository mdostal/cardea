// The format check of the speech port: by the first bytes, whatever a provider calls its answer.
import { expect, it } from 'vitest';
import { speechFormatOf } from '../../src/index.js';

const bytes = (...values: (number | string)[]) =>
  Uint8Array.from(values.flatMap((v) => (typeof v === 'number' ? [v] : [...v].map((c) => c.charCodeAt(0)))));

it('audio is known by its first bytes', () => {
  // With a tag, and the frames of MPEG 1, 2 and 2.5 with and without a checksum.
  for (const audio of [bytes('ID3', 4, 0), ...[0xfb, 0xfa, 0xf3, 0xf2, 0xe3, 0xe2].map((b) => bytes(0xff, b, 0x90))]) {
    expect(speechFormatOf(audio)).toBe('mp3');
  }
  expect(speechFormatOf(bytes('RIFF', 36, 0, 0, 0, 'WAVEfmt '))).toBe('wav');
  // AAC shares the first eleven bits; the others are an image in a RIFF file, an error page and samples.
  for (const other of [
    bytes(0xff, 0xf1, 0x50),
    bytes(0xff, 0xf9, 0x50),
    bytes('RIFF', 36, 0, 0, 0, 'WEBP'),
    bytes('<html>'),
    bytes('{"error":'),
    bytes(0, 0, 0, 0),
    bytes(0xff),
    bytes(),
  ]) {
    expect(speechFormatOf(other)).toBeUndefined();
  }
});
