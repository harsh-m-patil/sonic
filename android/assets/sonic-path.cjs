'use strict';
// Sonic runtime data lives under ~/sonic (Termux home). Legacy Termux installs used ~/.pi/sonic.
function sonicHome() {
  return path.join(process.env.HOME, 'sonic');
}

// Set only by the APK's bundled runtime.
function sonicEmbedded() {
  return process.env.SONIC_EMBEDDED === '1';
}

function sonicRuntimeRoot() {
  if (process.env.SONIC_RUNTIME) return process.env.SONIC_RUNTIME;
  const next = sonicHome();
  const legacy = path.join(process.env.HOME, '.pi', 'sonic');
  if (!fs.existsSync(path.join(next, 'node_modules')) && fs.existsSync(path.join(legacy, 'node_modules'))) {
    return legacy;
  }
  return next;
}

// Appended to bridge.cjs in the Termux bundle (no CommonJS loader).