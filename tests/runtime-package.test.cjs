const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const packageScript = fs.readFileSync(path.join(__dirname, '../tools/runtime/package.cjs'), 'utf8');

test('embedded OpenCode must not npm-install linux CLI packages', () => {
  const sdk = fs.readFileSync(path.join(__dirname, '../android/assets/opencode-sdk.cjs'), 'utf8');
  assert.match(sdk, /sonicEmbedded\(\)/);
  assert.match(sdk, /if \(sonicEmbedded\(\)\)/);
});

test('bundled runtime zip must not ship ELF binaries under data/bin', () => {
  // EmbeddedRuntime unpacks the zip first, then creates bin/ and lib/ for native symlinks.
  // Any file under bin/ in the archive makes install fail on Android (FileAlreadyExistsException).
  assert.doesNotMatch(packageScript, /copy\([^,]+,\s*data\s*\+\s*['"]\/bin\//);
  assert.match(packageScript, /gnuLinuxInterpreter/);
  assert.match(packageScript, /tryBundleOpencode/);
  assert.match(packageScript, /opencode-termux/);
  assert.match(packageScript, /findCompiler/);
});