// Builds the runtime. With an argument, also writes the whole script there.
import {build} from 'esbuild';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const options = {
  absWorkingDir: here, entryPoints: ['vendor/effect.ts'], outfile: '../../build/runtime/effect.js',
  bundle: true, platform: 'node', target: 'node22', legalComments: 'none', logLevel: 'warning',
};
const {metafile} = await build({...options, format: 'esm', metafile: true, write: false});
const exported = Object.values(metafile.outputs)[0].exports;
await build({...options, format: 'iife', globalName: 'effectModule', minify: true,
  footer: {js: `const {${exported.join(', ')}} = effectModule;`}});

if (process.argv[2]) fs.writeFileSync(process.argv[2], createRequire(import.meta.url)('./source.cjs').source());
