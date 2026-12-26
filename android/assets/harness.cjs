'use strict';

const HARNESSES = new Set(['pi', 'cursor', 'opencode']);

function metaFile(dir, session) {
  return path.join(dir, `${session}.meta.json`);
}

function readMeta(dir, session) {
  try {
    const data = JSON.parse(fs.readFileSync(metaFile(dir, session), 'utf8'));
    if (HARNESSES.has(data.harness)) return data;
  } catch {}
  return {harness: 'pi'};
}

function writeMeta(dir, session, meta) {
  fs.writeFileSync(metaFile(dir, session), JSON.stringify(meta), {mode: 0o600});
}

function resolveHarness(dir, session, requested) {
  const meta = readMeta(dir, session);
  let harness = meta.harness || 'pi';
  if (requested && HARNESSES.has(requested)) harness = requested;
  if (harness !== meta.harness) {
    const next = {...meta, harness};
    if (harness === 'pi') {
      delete next.agentId;
      delete next.opencodeSessionId;
    }
    writeMeta(dir, session, next);
  }
  return harness;
}

async function openHarness(dir, thread, emit, launch, seed, requestedHarness, deps) {
  const harness = resolveHarness(dir, thread.session, requestedHarness);
  if (harness === 'cursor') {
    await ensureCursorSdkInstalled();
    return deps.openCursor(dir, thread, emit, launch, seed, deps);
  }
  if (harness === 'opencode') {
    await ensureOpencodeInstalled();
    return deps.openOpencode(dir, thread, emit, launch, seed, deps);
  }
  return deps.openDurable(dir, thread, emit, launch, seed, deps.login);
}

// Appended to bridge.cjs in the Termux bundle (no CommonJS loader).