import {requireOptionalNativeModule, type NativeModule} from 'expo';
import type {BridgeEvent, ProviderEvent} from './protocol';
import type {Listener, Transport} from './transport';

type Line = {line: string};
declare class SonicRuntime extends NativeModule<{onMessage(e: Line): void; onProvider(e: Line): void}> {
  provider(): string;
  connect(): void;
  restart(): void;
  send(line: string): void;
  providerRequest(line: string): void;
  signingIn(active: boolean): void;
  resetAccounts(): Promise<boolean>;
}

const runtime = requireOptionalNativeModule<SonicRuntime>('SonicRuntime');

function parse<T>(line: string): T | null {
  try {
    return JSON.parse(line) as T;
  } catch {
    return null;
  }
}

export function nativeTransport(): Transport | null {
  if (!runtime) return null;
  let subscriptions: {remove(): void}[] = [];
  return {
    demo: false,
    connect(listener: Listener) {
      subscriptions.forEach(s => s.remove());
      subscriptions = [
        runtime.addListener('onMessage', ({line}) => {
          const event = parse<BridgeEvent>(line);
          if (event) listener.onEvent(event);
        }),
        runtime.addListener('onProvider', ({line}) => {
          const event = parse<ProviderEvent>(line);
          if (event) listener.onProvider(event);
        }),
      ];
      runtime.connect();
    },
    restart: () => runtime.restart(),
    send: request => runtime.send(JSON.stringify(request)),
    provider: () => runtime.provider(),
    providerRequest: request => runtime.providerRequest(JSON.stringify(request)),
    signingIn: active => runtime.signingIn(active),
    resetAccounts: () => runtime.resetAccounts(),
  };
}
