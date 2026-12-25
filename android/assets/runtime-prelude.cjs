'use strict';
// Shared requires for the concatenated Termux bridge bundle (single node -e script).
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const {execFile, spawn} = require('node:child_process');
const {createHash, randomUUID} = require('node:crypto');
const {pathToFileURL} = require('node:url');