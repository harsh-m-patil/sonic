// The parts of Effect the runtime uses, bundled once for all sources.
export {Cache, Cause, Context, Data, Deferred, Effect, Exit, Fiber, Layer, Option, Schedule, Scope, Semaphore, Stream} from 'effect';
// Schema is large, so take only what is used and leave the rest out of the bundle.
import {Array, Finite, Record, String, Struct, StructWithRest, Unknown, decodeUnknownEffect, fromJsonString, optional} from 'effect/Schema';
export const Schema = {Array, Finite, Record, String, Struct, StructWithRest, Unknown, decodeUnknownEffect, fromJsonString, optional};
