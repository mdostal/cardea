// The look of a company's home page (PANT-3520): offered from its own marks, in the expected form only.
import { expect, it } from 'vitest';
import { logoImage, lookOf } from '../../src/knowledge/site-look.js';

const HOME = new URL('https://studio.example/');

it('finds the name, colour, logo and social pages, and leaves out share buttons and odd values', () => {
  const { looks, logo } = lookOf(
    `<title>Example Studio | Signs</title>
     <meta name="theme-color" content="red;background:url(x)"><meta name="theme-color" content="#0A5C4F">
     <a href="https://www.instagram.com/examplestudio/">Follow</a>
     <a href="https://www.facebook.com/sharer/sharer.php?u=x">Share</a>
     <a href="https://facebook.com.evil.example/page">No</a><a href="javascript:alert(1)">No</a>
     <img class="site-logo" src="/img/mark.png" alt="">`,
    HOME,
  );
  expect(looks).toEqual([
    { field: 'name', value: 'Example Studio' },
    { field: 'colour', value: '#0a5c4f' },
    { field: 'link', value: 'https://www.instagram.com/examplestudio' },
  ]);
  expect(logo?.href).toBe('https://studio.example/img/mark.png');
});

it('takes the site name before the title', () => {
  const html = '<meta property="og:site_name" content="Example &amp; Co"><title>Home - Other</title>';
  expect(lookOf(html, HOME).looks).toEqual([{ field: 'name', value: 'Example & Co' }]);
});

it('believes the bytes of a logo and not what it is called', () => {
  expect(logoImage(Buffer.from('89504e470d0a1a0a00', 'hex'))).toMatch(/^data:image\/png;base64,/);
  expect(logoImage(Buffer.from('<svg onload="x()"/>'))).toBeUndefined();
  expect(logoImage(Buffer.concat([Buffer.from('ffd8ff', 'hex'), Buffer.alloc(300 * 1024)]))).toBeUndefined();
});
