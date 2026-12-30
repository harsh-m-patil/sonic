// Markdown for android/assets/markdown.js: @pierre/words, with its parser as WebAssembly.
import {renderToHtml} from '@pierre/words';

// `incomplete` closes syntax that a reply hasn't finished writing.
export const html = (text, incomplete = false) => new TextDecoder().decode(renderToHtml(text, {math: true, cjk: true, incomplete}));
