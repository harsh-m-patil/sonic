import type {BridgeEvent, ProviderEvent, ProviderRequest, Request} from './protocol';

export type Listener = {
  onEvent(event: BridgeEvent): void;
  onProvider(event: ProviderEvent): void;
};

export interface Transport {
  /** True when replies are scripted and nothing runs on the device. */
  readonly demo: boolean;
  connect(listener: Listener): void;
  /** Start the runtime again, for example after the active account changes. */
  restart(): void;
  send(request: Request): void;
  provider(): string;
  providerRequest(request: ProviderRequest): void;
  signingIn(active: boolean): void;
  resetAccounts(): Promise<boolean>;
}
