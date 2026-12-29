'use strict';
// Cursor sign-in modeled on t3code packages/provider-cursor/src/server/auth.ts:
// InMemoryCredentialStore during browser login, commit to FileCredentialStore,
// CURSOR_API_KEY overrides browser flow, openBrowser: false + onLoginUrl for hosts.
const AUTH_TIMEOUT_MS = 300_000;
const API_KEY_NAME = 'Sonic (Termux)';

function loginFailureDetail(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : '';
  if (message.startsWith('Login succeeded, but creating an SDK API key failed')) {
    return 'Cursor signed you in but could not create an API key. Your team may restrict API keys; use CURSOR_API_KEY in Termux instead.';
  }
  if (message.startsWith('Login failed or timed out')) {
    return 'Cursor sign-in failed or timed out. Check network access, then try again.';
  }
  return 'Cursor sign-in failed. Start sign-in again.';
}

function createCursorAuth() {
  const configuredKey: string | undefined = process.env.CURSOR_API_KEY?.trim() || undefined;
  let storePromise: Promise<CursorCredentialStore> | undefined;
  let operation: CursorOperation = 'idle';
  let active: CursorActiveFlow | undefined;
  let state: CursorAuthState = idleState();

  function idleState(): CursorAuthState {
    return {
      phase: 'idle',
      flowId: null,
      authorizationUrl: null,
      expiresAt: null,
      message: configuredKey ? 'Using CURSOR_API_KEY from the environment.' : null,
      usesApiKey: !!configuredKey,
    };
  }

  async function credentialStore(): Promise<CursorCredentialStore> {
    if (!storePromise) {
      storePromise = loadCursorSdk().then(({FileCredentialStore, getDefaultSdkAuthPath}) =>
        new FileCredentialStore(getDefaultSdkAuthPath()));
    }
    return storePromise;
  }

  function publish(patch: Partial<CursorAuthState>) {
    state = {...state, ...patch};
    active?.emit({kind: 'cursor_auth', ...state, sdkReady: cursorSdkInstalled()});
  }

  async function mergeView(snapshot: CursorAuthState = state) {
    const sdkReady = cursorSdkInstalled();
    let signedIn = false;
    if (configuredKey) {
      signedIn = true;
    } else if (sdkReady && snapshot.phase === 'idle' && operation === 'idle') {
      try {
        const sdk = await loadCursorSdk();
        const store = await credentialStore();
        const status = await sdk.Cursor.auth.status({store});
        signedIn = status.status === 'logged-in';
      } catch {}
    } else if (snapshot.phase === 'succeeded') {
      signedIn = true;
    }
    const inFlow = ['starting', 'waiting', 'verifying'].includes(snapshot.phase);
    return {
      ...snapshot,
      sdkReady,
      signedIn,
      canSignIn: sdkReady && !signedIn && !configuredKey && snapshot.phase === 'idle' && operation === 'idle',
      canSignOut: signedIn && !configuredKey && !inFlow && operation === 'idle',
      canCopyLink: snapshot.phase === 'waiting' && !!snapshot.authorizationUrl,
      usesApiKey: !!configuredKey,
    };
  }

  async function readApiKey(): Promise<string | undefined> {
    if (configuredKey) return configuredKey;
    if (!cursorSdkInstalled()) return undefined;
    const store = await credentialStore();
    const credentials = await store.load();
    if (!credentials?.apiKey) return undefined;
    if (credentials.apiKeyExpiresAtMs !== undefined && credentials.apiKeyExpiresAtMs <= Date.now())
      return undefined;
    return credentials.apiKey;
  }

  async function authStatus() {
    if (!cursorSdkInstalled()) {
      return {status: 'logged-out', sdkReady: false, usesApiKey: false};
    }
    if (configuredKey) {
      return {status: 'logged-in', source: 'env', usesApiKey: true, sdkReady: true};
    }
    const sdk = await loadCursorSdk();
    const store = await credentialStore();
    const status = await sdk.Cursor.auth.status({store});
    return {...status, usesApiKey: false, sdkReady: true};
  }

  async function requireApiKey(): Promise<string> {
    if (operation !== 'idle') throw Error('Cursor sign-in or sign-out is in progress. Try again when it finishes.');
    await ensureCursorSdkInstalled();
    const apiKey = await readApiKey();
    if (!apiKey) {
      throw Error('Sign in to Cursor to use it, or set CURSOR_API_KEY.');
    }
    return apiKey;
  }

  async function startLogin(emit: Emit) {
    await ensureCursorSdkInstalled();
    if (configuredKey) {
      throw Error('Remove CURSOR_API_KEY from the environment before using browser sign-in.');
    }
    if (operation !== 'idle') throw Error('Cursor sign-in is already in progress.');
    const id = randomUUID();
    const controller = new AbortController();
    const flow: CursorActiveFlow = {id, controller, emit};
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
      const sdk = await loadCursorSdk();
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
              message: 'Finish signing in in your browser, then return to Sonic.',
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
        phase: 'idle',
        flowId: null,
        authorizationUrl: null,
        expiresAt: null,
        message: 'Signed in to Cursor.',
        signedIn: true,
      });
      const view = await mergeView(state);
      emit({kind: 'cursor_auth', ...view});
      return view;
    } catch (err) {
      const aborted = controller.signal.aborted;
      publish({
        phase: aborted ? 'cancelled' : 'failed',
        flowId: null,
        authorizationUrl: null,
        expiresAt: null,
        message: aborted ? 'Cursor sign-in was cancelled.' : loginFailureDetail(err),
        signedIn: false,
      });
      if (!aborted) throw Error(loginFailureDetail(err));
      return await mergeView(state);
    } finally {
      clearTimeout(timeout);
      if (active === flow) active = undefined;
      operation = 'idle';
    }
  }

  async function cancelLogin(flowId: string | undefined) {
    if (!active || active.id !== flowId) throw Error('This sign-in is no longer active.');
    active.controller.abort();
    return await mergeView(state);
  }

  async function logout() {
    if (configuredKey) {
      throw Error('Remove CURSOR_API_KEY from the environment to disconnect it.');
    }
    if (operation !== 'idle') throw Error('Cursor sign-in or sign-out is in progress.');
    operation = 'stopping';
    if (active) active.controller.abort();
    try {
      await ensureCursorSdkInstalled();
      const sdk = await loadCursorSdk();
      const store = await credentialStore();
      await sdk.Cursor.auth.logout({store});
      publish({...idleState(), message: 'Signed out of Cursor.', signedIn: false});
    } catch (err) {
      publish({phase: 'failed', message: 'Cursor sign-out failed. Try again.', signedIn: false});
      throw err;
    } finally {
      operation = 'idle';
      active = undefined;
    }
    return await mergeView(state);
  }

  function snapshot() {
    return {...state};
  }

  async function view() {
    return mergeView(state);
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
    view,
    usesApiKey: !!configuredKey,
  };
}

// Appended to bridge.cjs in the Termux bundle (no CommonJS loader).
