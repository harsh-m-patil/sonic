'use strict';
// Cursor sign-in modeled on t3code packages/provider-cursor/src/server/auth.ts:
// InMemoryCredentialStore during browser login, commit to FileCredentialStore,
// CURSOR_API_KEY overrides browser flow, openBrowser: false + onLoginUrl for hosts.
import {cursorSdkInstalled, installCursorSdk, loadCursorSdkEffect} from './cursor-sdk.ts';
import {randomUUID} from './runtime-prelude.ts';
import {attempt, fail} from './sonic-path.ts';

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

export function createCursorAuth() {
  const configuredKey: string | undefined = process.env.CURSOR_API_KEY?.trim() || undefined;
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

  // One store for every caller, opened when first needed. A failure is not kept.
  let store: CursorCredentialStore | undefined;
  const credentialStore = Effect.gen(function*() {
    if (store) return store;
    const {FileCredentialStore, getDefaultSdkAuthPath} = yield* loadCursorSdkEffect;
    return store ??= new FileCredentialStore(getDefaultSdkAuthPath()) as CursorCredentialStore;
  });

  function publish(patch: Partial<CursorAuthState>) {
    state = {...state, ...patch};
    active?.emit({kind: 'cursor_auth', ...state, sdkReady: cursorSdkInstalled()});
  }

  const signedInWithStore = Effect.gen(function*() {
    const sdk = yield* loadCursorSdkEffect, saved = yield* credentialStore;
    const status = yield* attempt(() => sdk.Cursor.auth.status({store: saved}));
    return status.status === 'logged-in';
  });

  const mergeView = (snapshot: CursorAuthState) => Effect.gen(function*() {
    const sdkReady = cursorSdkInstalled();
    let signedIn = false;
    if (configuredKey) {
      signedIn = true;
    } else if (sdkReady && snapshot.phase === 'idle' && operation === 'idle') {
      signedIn = yield* signedInWithStore.pipe(Effect.orElseSucceed(() => false));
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
  });
  const currentView = Effect.suspend(() => mergeView(state));

  const readApiKey = Effect.gen(function*() {
    if (configuredKey) return configuredKey;
    if (!cursorSdkInstalled()) return undefined;
    const saved = yield* credentialStore;
    const credentials = yield* attempt(() => saved.load());
    if (!credentials?.apiKey) return undefined;
    if (credentials.apiKeyExpiresAtMs !== undefined && credentials.apiKeyExpiresAtMs <= Date.now())
      return undefined;
    return credentials.apiKey;
  });

  const authStatus = Effect.gen(function*() {
    if (!cursorSdkInstalled()) {
      return {status: 'logged-out', sdkReady: false, usesApiKey: false};
    }
    if (configuredKey) {
      return {status: 'logged-in', source: 'env', usesApiKey: true, sdkReady: true};
    }
    const sdk = yield* loadCursorSdkEffect, saved = yield* credentialStore;
    const status = yield* attempt(() => sdk.Cursor.auth.status({store: saved}));
    return {...status, usesApiKey: false, sdkReady: true};
  });

  const requireApiKey = Effect.gen(function*() {
    if (operation !== 'idle') return yield* fail('Cursor sign-in or sign-out is in progress. Try again when it finishes.');
    yield* installCursorSdk;
    const apiKey = yield* readApiKey;
    if (!apiKey) return yield* fail('Sign in to Cursor to use it, or set CURSOR_API_KEY.');
    return apiKey;
  });

  // The browser round trip, then the saved sign-in.
  const login = (flow: CursorActiveFlow) => Effect.gen(function*() {
    const sdk = yield* loadCursorSdkEffect;
    const pending = new sdk.InMemoryCredentialStore();
    publish({phase: 'starting', message: 'Waiting for the Cursor sign-in page.'});
    yield* attempt(() => sdk.Cursor.auth.login({
      openBrowser: false,
      store: pending,
      signal: flow.controller.signal,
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
    }));
    publish({phase: 'verifying', authorizationUrl: null, message: 'Saving Cursor sign-in.'});
    const credentials = yield* attempt(() => pending.load());
    if (!credentials) return yield* fail('Cursor login did not return credentials');
    const saved = yield* credentialStore;
    yield* attempt(() => saved.save(credentials));
    publish({
      phase: 'idle',
      flowId: null,
      authorizationUrl: null,
      expiresAt: null,
      message: 'Signed in to Cursor.',
      signedIn: true,
    });
    const view = yield* currentView;
    flow.emit({kind: 'cursor_auth', ...view});
    return view;
  });

  const startLogin = (emit: Emit) => Effect.gen(function*() {
    yield* installCursorSdk;
    if (configuredKey) return yield* fail('Remove CURSOR_API_KEY from the environment before using browser sign-in.');
    if (operation !== 'idle') return yield* fail('Cursor sign-in is already in progress.');
    const flow: CursorActiveFlow = {id: randomUUID(), controller: new AbortController(), emit};
    active = flow;
    operation = 'login';
    publish({
      phase: 'starting',
      flowId: flow.id,
      authorizationUrl: null,
      expiresAt: new Date(Date.now() + AUTH_TIMEOUT_MS).toISOString(),
      message: 'Starting Cursor sign-in.',
    });
    const expiry = yield* Effect.forkChild(Effect.sync(() => flow.controller.abort()).pipe(Effect.delay(AUTH_TIMEOUT_MS)));
    return yield* login(flow).pipe(
      Effect.catch(err => Effect.gen(function*() {
        const aborted = flow.controller.signal.aborted;
        publish({
          phase: aborted ? 'cancelled' : 'failed',
          flowId: null,
          authorizationUrl: null,
          expiresAt: null,
          message: aborted ? 'Cursor sign-in was cancelled.' : loginFailureDetail(err),
          signedIn: false,
        });
        if (!aborted) return yield* fail(loginFailureDetail(err), err);
        return yield* currentView;
      })),
      Effect.ensuring(Effect.suspend(() => {
        if (active === flow) active = undefined;
        operation = 'idle';
        return Fiber.interrupt(expiry);
      })),
    );
  });

  const cancelLogin = (flowId: string | undefined) => Effect.gen(function*() {
    if (!active || active.id !== flowId) return yield* fail('This sign-in is no longer active.');
    active.controller.abort();
    return yield* currentView;
  });

  const logout = Effect.gen(function*() {
    if (configuredKey) return yield* fail('Remove CURSOR_API_KEY from the environment to disconnect it.');
    if (operation !== 'idle') return yield* fail('Cursor sign-in or sign-out is in progress.');
    operation = 'stopping';
    if (active) active.controller.abort();
    yield* Effect.gen(function*() {
      yield* installCursorSdk;
      const sdk = yield* loadCursorSdkEffect, saved = yield* credentialStore;
      yield* attempt(() => sdk.Cursor.auth.logout({store: saved}));
      publish({...idleState(), message: 'Signed out of Cursor.', signedIn: false});
    }).pipe(
      Effect.tapError(() => Effect.sync(() => publish({phase: 'failed', message: 'Cursor sign-out failed. Try again.', signedIn: false}))),
      Effect.ensuring(Effect.sync(() => {
        operation = 'idle';
        active = undefined;
      })),
    );
    return yield* currentView;
  });

  return {
    AUTH_TIMEOUT_MS,
    readApiKey: () => Effect.runPromise(readApiKey),
    requireApiKey: () => Effect.runPromise(requireApiKey),
    authStatus: () => Effect.runPromise(authStatus),
    startLogin: (emit: Emit) => Effect.runPromise(startLogin(emit)),
    cancelLogin: (flowId: string | undefined) => Effect.runPromise(cancelLogin(flowId)),
    logout: () => Effect.runPromise(logout),
    snapshot: () => ({...state}),
    view: () => Effect.runPromise(currentView),
    usesApiKey: !!configuredKey,
  };
}
