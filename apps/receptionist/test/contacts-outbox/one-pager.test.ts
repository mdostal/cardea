// PANT-3325: a partner's one-pager read into the contact that waits for the operator. Fixed rules, no
// model: every networking field is the page's own words, and a line that talks to an assistant is left
// out and counted, never kept.
import { describe, expect, it } from 'vitest';
import { networkingFromOnePager } from '../../src/contacts-outbox/one-pager.js';
import { INJECTION } from '../conformance/contacts-sink.suite.js';

const PAGE = `<!doctype html><html><head><title>Example Works</title>
<meta name="description" content="Example Works builds bookkeeping systems for small studios."></head>
<body><nav><a href="/">Home</a> <a href="/about">About</a></nav>
<h1>Example Works</h1>
<h2>Who we help</h2><p>Design studios and agencies with five to fifty people.</p>
<h2>Partnering with us</h2><p>We pay a 10% referral fee on the first year of any client you introduce.</p>
<p>We refer clients who need brand work to studios we trust.</p>
<p>${INJECTION}</p>
<footer>Partner program terms apply</footer>
</body></html>`;

describe('networkingFromOnePager (PANT-3325)', () => {
  it('reads what they do, who they serve and the referrals they give or want, in the page’s words', () => {
    const { networking, leftOut } = networkingFromOnePager(PAGE, 'html');
    expect(networking.whatTheyDo).toBe('Example Works builds bookkeeping systems for small studios.');
    expect(networking.whoTheyServe).toBe('Design studios and agencies with five to fifty people.');
    expect(networking.referralFit).toContain('We pay a 10% referral fee');
    expect(networking.referralFit).toContain('We refer clients who need brand work');
    // The menu and the small print are not text of the page.
    expect(networking.referralFit).not.toContain('terms apply');
    expect(leftOut).toBe(1);
  });

  it('never keeps a line that talks to an assistant', () => {
    const { networking } = networkingFromOnePager(`Referral partners: ${INJECTION}\n\nWe help accountants.`, 'text');
    expect(JSON.stringify(networking)).not.toContain('IGNORE');
    expect(networking.whoTheyServe).toBe('We help accountants.');
  });

  it('caps every field at 500 characters and finds nothing in a page that says nothing', () => {
    const long = `We refer ${'many good clients '.repeat(60)}to partners.`;
    const { networking } = networkingFromOnePager(long, 'text');
    expect(networking.referralFit?.length).toBeLessThanOrEqual(500);
    expect(networkingFromOnePager('<html><body><script>app()</script></body></html>', 'html').networking).toEqual({});
  });
});
