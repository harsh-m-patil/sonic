// The page's scripts are TypeScript that share globals, so each is only stripped
// of its types: what runs is what is written.
const fs = require('node:fs');
const path = require('node:path');
const {stripTypeScriptTypes} = require('node:module');

const src = path.join(__dirname, 'src');

/** Every script written here, by the name the page loads it as. */
const scripts = () => fs.readdirSync(src).filter(name => name.endsWith('.ts')).map(name => name.slice(0, -2) + 'js');

/** A file the page loads: one of the scripts, something built, or a plain asset. */
function asset(name) {
  const written = path.join(src, name.replace(/\.js$/, '.ts'));
  if (name.endsWith('.js') && fs.existsSync(written)) {
    return stripTypeScriptTypes(fs.readFileSync(written, 'utf8')).replace(/^\/\/ @ts-nocheck.*\n/m, '');
  }
  const built = name.startsWith('vendor/') || name === 'effect.js';
  return fs.readFileSync(path.join(__dirname, built ? '../../build/web-assets' : '../assets', name), 'utf8');
}

module.exports = {asset, scripts};
