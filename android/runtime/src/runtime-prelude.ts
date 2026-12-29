'use strict';
// Shared requires for the concatenated runtime bundle. See ../files.txt.
const net: typeof import('node:net') = require('node:net');
const fs: typeof import('node:fs') = require('node:fs');
const path: typeof import('node:path') = require('node:path');
const {execFile, spawn}: typeof import('node:child_process') = require('node:child_process');
const {createHash, randomUUID}: typeof import('node:crypto') = require('node:crypto');
const {pathToFileURL}: typeof import('node:url') = require('node:url');