const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const packageScript = fs.readFileSync(path.join(__dirname, '../tools/runtime/package.cjs'), 'utf8');

test('bundled runtime zip must not ship ELF binaries under data/bin', () => {
  // EmbeddedRuntime unpacks the zip first, then creates bin/ and lib/ for native symlinks.
  // Any file under bin/ in the archive makes install fail on Android (FileAlreadyExistsException).
  assert.doesNotMatch(packageScript, /copy\([^,]+,\s*data\s*\+\s*['"]\/bin\//);
  assert.match(packageScript, /shipNative\(oc,'bin\/opencode'\)/);
});