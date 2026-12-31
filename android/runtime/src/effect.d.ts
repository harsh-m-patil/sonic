// What vendor/effect.ts puts in the runtime's shared scope.
declare const Cache: typeof import('effect/Cache');
declare const Cause: typeof import('effect/Cause');
declare const Context: typeof import('effect/Context');
declare const Data: typeof import('effect/Data');
declare const Deferred: typeof import('effect/Deferred');
declare namespace Deferred { type Deferred<A, E = never> = import('effect/Deferred').Deferred<A, E>; }
declare const Effect: typeof import('effect/Effect');
declare namespace Effect { type Effect<A, E = never, R = never> = import('effect/Effect').Effect<A, E, R>; }
declare const Exit: typeof import('effect/Exit');
declare const Fiber: typeof import('effect/Fiber');
declare const Layer: typeof import('effect/Layer');
declare const Option: typeof import('effect/Option');
declare namespace Fiber { type Fiber<A, E = never> = import('effect/Fiber').Fiber<A, E>; }
declare const Schedule: typeof import('effect/Schedule');
declare const Scope: typeof import('effect/Scope');
declare namespace Scope { type Scope = import('effect/Scope').Scope; }
declare const Semaphore: typeof import('effect/Semaphore');
declare namespace Semaphore { type Semaphore = import('effect/Semaphore').Semaphore; }
declare const Stream: typeof import('effect/Stream');
declare const Schema: Pick<typeof import('effect/Schema'), 'Array' | 'Finite' | 'Record' | 'String' | 'Struct' | 'StructWithRest' |
  'Unknown' | 'decodeUnknownEffect' | 'fromJsonString' | 'optional'>;
