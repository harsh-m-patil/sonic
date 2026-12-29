// What vendor/effect.ts puts in the runtime's shared scope.
declare const Cause: typeof import('effect/Cause');
declare const Data: typeof import('effect/Data');
declare const Deferred: typeof import('effect/Deferred');
declare namespace Deferred { type Deferred<A, E = never> = import('effect/Deferred').Deferred<A, E>; }
declare const Effect: typeof import('effect/Effect');
declare namespace Effect { type Effect<A, E = never, R = never> = import('effect/Effect').Effect<A, E, R>; }
declare const Exit: typeof import('effect/Exit');
declare const Fiber: typeof import('effect/Fiber');
declare namespace Fiber { type Fiber<A, E = never> = import('effect/Fiber').Fiber<A, E>; }
