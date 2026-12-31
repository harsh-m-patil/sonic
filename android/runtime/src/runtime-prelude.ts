'use strict';
// Node's modules and where the runtime is running. Everything else may depend on this.
export const net: typeof import('node:net') = require('node:net');
export const fs: typeof import('node:fs') = require('node:fs');
export const path: typeof import('node:path') = require('node:path');
export const {execFile, spawn}: typeof import('node:child_process') = require('node:child_process');
export const {createHash, randomUUID}: typeof import('node:crypto') = require('node:crypto');
export const {pathToFileURL}: typeof import('node:url') = require('node:url');

// Only the bundled APK runtime owns embedded mode; Termux profiles may export SONIC_*.
if(!process.env.SONIC_RUNTIME) delete process.env.SONIC_EMBEDDED;
export const embedded = process.env.SONIC_EMBEDDED==='1';
export const home = process.env.HOME!;
export const projects = embedded ? path.join(fs.realpathSync(home),'Projects') : home;
export const bin = path.join(process.env.PREFIX || '','bin');
export const run = (require('node:util') as typeof import('node:util')).promisify(execFile);
