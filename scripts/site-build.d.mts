// Types for the tests that import the website build (scripts/site-build.mjs).
import type { Ledger } from './live-checks.mjs';

export interface CostRow {
  provider: string;
  what: string;
  price: string;
  /** The day the price was read, YYYY-MM-DD. */
  date: string;
  /** The page it was read on. */
  source: string;
}
export declare const REPO_URL: string;
export declare const INSTALL_LINE: string;
export declare const PAGE_CSP: string;
export declare const DEMO_CSP: string;
export declare function pageItems(html: string): string[];
export declare function checkSiteClaims(file: string, html: string, ledger: Ledger | undefined): string[];
export declare function externalLoads(html: string): string[];
export declare function costRows(): CostRow[];
export declare function renderCosts(rows?: CostRow[]): string;
export declare function renderProven(ledger: Ledger | undefined): string;
export declare function macDownload(version?: string): string;
export declare function withDemoPolicy(html: string): string;
export declare function buildSite(options: {
  root?: string;
  out: string;
  demo: string;
  version?: string;
  ledger?: Ledger;
}): string;
