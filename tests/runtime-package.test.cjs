const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = name => fs.readFileSync(path.join(__dirname, '../tools/runtime', name), 'utf8');

test('the bundled runtime ships Pi without the other harnesses', () => {
  const {dependencies, optionalDependencies} = JSON.parse(read('package.json'));
  assert.deepEqual(Object.keys(dependencies), ['@earendil-works/pi-coding-agent', '@earendil-works/pi-durable']);
  assert.equal(optionalDependencies, undefined);
  assert.doesNotMatch(read('package.cjs'), /opencode|cursor|\bbun\b/i);
});

test('bundled runtime zip must not ship ELF binaries under data/bin', () => {
  // EmbeddedRuntime unpacks the zip first, then creates bin/ and lib/ for native symlinks.
  // Any file under bin/ in the archive makes install fail on Android (FileAlreadyExistsException).
  assert.doesNotMatch(read('package.cjs'), /copy\([^,]+,\s*data\s*\+\s*['"]\/bin\//);
});
