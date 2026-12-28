// Setup's own words with their web addresses made into links (PANT-3358), so that a step which sends you to a
// provider is one click. Only a whole https address becomes a link; everything else stays text, never markup.
import { Fragment } from 'react';

const ADDRESS = /(https:\/\/[^\s<>"]+)/;

/** The address to go to, without the full stop or comma that ends the sentence. */
function trimmed(address: string): { href: string; rest: string } {
  const href = address.replace(/[.,;:!?)]+$/, '');
  return { href, rest: address.slice(href.length) };
}

export function WithLinks({ text }: { text: string }) {
  return text.split(ADDRESS).map((part, at) => {
    const { href, rest } = trimmed(part);
    // A split with one group puts the addresses at the odd places. The text never changes order.
    const key = `${at}`;
    if (at % 2 === 0 || !URL.canParse(href)) return <Fragment key={key}>{part}</Fragment>;
    const { host, pathname, search } = new URL(href);
    return (
      <Fragment key={key}>
        <a href={href} target="_blank" rel="noopener noreferrer">
          {`${host}${pathname === '/' ? '' : pathname}${search ? '…' : ''}`}
        </a>
        {rest}
      </Fragment>
    );
  });
}
