// In a checkout, the lesson checker's rule table is the repository's own (scripts/scan-rules.mjs). The build replaces
// this file in dist/share/ with a copy of that table (scripts/copy-assets.mjs), so the image needs no scripts/.
export * from '../../../../scripts/scan-rules.mjs';
