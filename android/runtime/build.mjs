// Bundles the TypeScript modules into scripts that join the runtime like any other
// source (see ../assets/runtime-files.txt). Their exports become top-level names.
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
for (const name of ['codex-runtime']) {
  const global = name.replace(/-(\w)/g, (_, c) => c.toUpperCase())+'Module';
  const options = {
    absWorkingDir: here, entryPoints: [`src/${name}.ts`], outfile: `../../build/ts/${name}.cjs`,
    bundle: true, platform: 'node', target: 'node22', legalComments: 'none', logLevel: 'warning',
  };
  const {metafile} = await build({...options, format: 'esm', metafile: true, write: false});
  const exported = Object.values(metafile.outputs)[0].exports;
  await build({...options, format: 'iife', globalName: global, minify: true,
    footer: {js: `const {${exported.join(', ')}} = ${global};`}});
}
