// Writes the page's scripts, and the parts of Effect they use, beside the vendored libraries.
import fs from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const require = createRequire(import.meta.url);
const {build} = require('../runtime/node_modules/esbuild');
const {asset, scripts} = require('./source.cjs');
const out = fileURLToPath(new URL('../../build/web-assets/', import.meta.url));
const options = {
  absWorkingDir: fileURLToPath(new URL('.', import.meta.url)), entryPoints: ['effect.ts'],
  nodePaths: ['../runtime/node_modules'], outfile: out + 'effect.js',
  bundle: true, platform: 'browser', target: 'es2023', legalComments: 'none', logLevel: 'warning',
};

fs.mkdirSync(out, {recursive: true});
for (const name of fs.readdirSync(out)) if (name.endsWith('.js')) fs.rmSync(out + name);
const {metafile} = await build({...options, format: 'esm', metafile: true, write: false});
const exported = Object.values(metafile.outputs)[0].exports;
await build({...options, format: 'iife', globalName: 'effectModule', minify: true,
  footer: {js: `const {${exported.join(', ')}} = effectModule;`}});
for (const name of scripts()) fs.writeFileSync(out + name, asset(name));
