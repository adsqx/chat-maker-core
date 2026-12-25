// Implemented by scripts/vendor.mjs, which writes dist/commonmark.js.
export {Node, Parser, HtmlRenderer} from 'commonmark';
export function decodeHTMLStrict(reference: string): string;
