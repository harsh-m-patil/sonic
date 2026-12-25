'use strict';
// Cursor sign-in modeled on t3code packages/provider-cursor/src/server/auth.ts:
// InMemoryCredentialStore during browser login, commit to FileCredentialStore,
// CURSOR_API_KEY overrides browser flow, openBrowser: false + onLoginUrl for hosts.
const AUTH_TIMEOUT_MS = 300_000;
const API_KEY_NAME = 'Sonic (Termux)';

function loginFailureDetail(cause) {
  const message = cause instanceof Error ? cause.message : '';
  if (message.startsWith('Login succeeded, but creating an SDK API key failed')) {
    return 'Cursor signed you in but could not create an API key. Your team may restrict API keys; use CURSOR_API_KEY in Termux instead.';
  }
  if (message.startsWith('Login failed or timed out')) {
    return 'Cursor sign-in failed or timed out. Check network access from Termux, then try again.';
  }
  return 'Cursor sign-in failed. Start sign-in again.';
}

async function loadSdk() {
  const home = process.env.HOME;
  const base = process.env.SONIC_CURSOR_RUNTIME || path.join(home, '.pi', 'sonic', 'cursor');
  const entry = path.join(base, 'node_modules', '@cursor/sdk', 'dist', 'esm', 'index.js');
  try {
    return await import(pathToFileURL(entry).href);
  } catch (err) {
    throw Error('Install the Cursor SDK with Copy setup in Termux, then reconnect. '+err.message);
  }
}

function createCursorAuth() {
  const configuredKey = process.env.CURSOR_API_KEY?.trim() || undefined;
  let storePromise;
  let operation = 'idle';
  /** @type {{ id: string, controller: AbortController, emit: (s: object)=>void } | undefined} */
  let active;
  let state = idleState();

  function idleState() {
    return {
      phase: 'idle',
      flowId: null,
      authorizationUrl: null,
      expiresAt: null,
      message: configuredKey ? 'Using CURSOR_API_KEY from the environment.' : null,
      usesApiKey: !!configuredKey,
    };
  }

  async function credentialStore() {
    if (!storePromise) {
      storePromise = loadSdk().then(({FileCredentialStore, getDefaultSdkAuthPath}) =>
        new FileCredentialStore(getDefaultSdkAuthPath()));
    }
    return storePromise;
  }

  function publish(patch) {
    state = {...state, ...patch};
    active?.emit({kind: 'cursor_auth', ...state});
  }

  async function readApiKey() {
    if (configuredKey) return configuredKey;
    const sdk = await loadSdk();
    const store = await credentialStore();
    const credentials = await store.load();
    if (!credentials?.apiKey) return undefined;
    if (credentials.apiKeyExpiresAtMs !== undefined && credentials.apiKeyExpiresAtMs <= Date.now())
      return undefined;
    return credentials.apiKey;
  }

  async function authStatus() {
    if (configuredKey) {
      return {status: 'logged-in', source: 'env', usesApiKey: true};
    }
    const sdk = await loadSdk();
    const store = await credentialStore();
    const status = await sdk.Cursor.auth.status({store});
    return {...status, usesApiKey: false};
  }

  async function requireApiKey() {
    if (operation !== 'idle') throw Error('Cursor sign-in or sign-out is in progress. Try again when it finishes.');
    const apiKey = await readApiKey();
    if (!apiKey) {
      throw Error('Sign in to Cursor from Sonic settings, or set CURSOR_API_KEY in Termux.');
    }
    return apiKey;
  }

  async function startLogin(emit) {
    if (configuredKey) {
      throw Error('Remove CURSOR_API_KEY from the environment before using browser sign-in.');
    }
    if (operation !== 'idle') throw Error('Cursor sign-in is already in progress.');
    const id = randomUUID();
    const controller = new AbortController();
    const flow = {id, controller, emit};
    active = flow;
    operation = 'login';
    const expiresAt = new Date(Date.now() + AUTH_TIMEOUT_MS).toISOString();
    publish({
      phase: 'starting',
      flowId: id,
      authorizationUrl: null,
      expiresAt,
      message: 'Starting Cursor sign-in.',
    });
    const timeout = setTimeout(() => controller.abort(), AUTH_TIMEOUT_MS);
    try {
      const sdk = await loadSdk();
      const pending = new sdk.InMemoryCredentialStore();
      publish({phase: 'starting', message: 'Waiting for the Cursor sign-in page.'});
      await sdk.Cursor.auth.login({
        openBrowser: false,
        store: pending,
        signal: controller.signal,
        apiKeyName: API_KEY_NAME,
        onLoginUrl: authorizationUrl => {
          if (active === flow) {
            publish({
              phase: 'waiting',
              authorizationUrl,
              message: 'Open the Cursor sign-in page and finish signing in. Sonic updates when sign-in completes.',
            });
          }
        },
      });
      publish({phase: 'verifying', authorizationUrl: null, message: 'Saving Cursor sign-in.'});
      const credentials = await pending.load();
      if (!credentials) throw Error('Cursor login did not return credentials');
      const store = await credentialStore();
      await store.save(credentials);
      publish({
        phase: 'succeeded',
        flowId: null,
        authorizationUrl: null,
        expiresAt: null,
        message: 'Signed in to Cursor.',
      });
      emit({kind: 'cursor_auth', ...state, signedIn: true});
      return state;
    } catch (err) {
      const aborted = controller.signal.aborted;
      publish({
        phase: aborted ? 'cancelled' : 'failed',
        flowId: null,
        authorizationUrl: null,
        expiresAt: null,
        message: aborted ? 'Cursor sign-in was cancelled.' : loginFailureDetail(err),
      });
      if (!aborted) throw Error(loginFailureDetail(err));
      return state;
    } finally {
      clearTimeout(timeout);
      if (active === flow) active = undefined;
      operation = 'idle';
    }
  }

  async function cancelLogin(flowId) {
    if (!active || active.id !== flowId) throw Error('This sign-in is no longer active.');
    active.controller.abort();
    return state;
  }

  async function logout() {
    if (configuredKey) {
      throw Error('Remove CURSOR_API_KEY from the environment to disconnect it.');
    }
    if (operation !== 'idle') throw Error('Cursor sign-in or sign-out is in progress.');
    operation = 'stopping';
    if (active) active.controller.abort();
    try {
      const sdk = await loadSdk();
      const store = await credentialStore();
      await sdk.Cursor.auth.logout({store});
      publish({...idleState(), phase: 'idle', message: 'Signed out of Cursor.'});
    } catch (err) {
      publish({phase: 'failed', message: 'Cursor sign-out failed. Try again.'});
      throw err;
    } finally {
      operation = 'idle';
      active = undefined;
    }
    return state;
  }

  function snapshot() {
    return {...state};
  }

  return {
    AUTH_TIMEOUT_MS,
    readApiKey,
    requireApiKey,
    authStatus,
    startLogin,
    cancelLogin,
    logout,
    snapshot,
    usesApiKey: !!configuredKey,
  };
}

// Appended to bridge.cjs in the Termux bundle (no CommonJS loader).