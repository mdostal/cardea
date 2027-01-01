// Types for the tests that import the website build (scripts/site-build.mjs).
import type { Ledger } from './live-checks.mjs';

export interface CostRow {
  provider: string;
  what: string;
  /** Its calls have a live check that has not passed: the row carries the page's mark. */
  unproven?: boolean;
  price: string;
  /** The day the price was read, YYYY-MM-DD. */
  date: string;
  /** The page it was read on. */
  source: string;
}
export declare const REPO_URL: string;
export declare const INSTALL_STEPS: string;
export declare const INSTALL_LINE: string;
export declare const PAGE_CSP: string;
export declare const DEMO_CSP: string;
export declare function pageItems(html: string): string[];
export declare function checkSiteClaims(file: string, html: string, ledger: Ledger | undefined): string[];
export declare function externalLoads(html: string): string[];
/** The page's small mark for what is not proven live: a link to the list, its words in its label. */
export declare const UNPROVEN_MARK: string;
export declare function costRows(): CostRow[];
export declare function renderCosts(rows?: CostRow[]): string;
export declare function renderProven(ledger: Ledger | undefined): string;
export declare function macDownload(version?: string): string;
export declare function withDemoPolicy(html: string): string;
export declare function buildSite(options: {
  root?: string;
  out: string;
  demo: string;
  face?: string;
  version?: string;
  ledger?: Ledger;
}): string;
