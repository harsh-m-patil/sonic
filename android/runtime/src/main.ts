// The entry point. The order here is the order the modules start in.
import {main} from './bridge.ts';
import './runtime-prelude.ts';
import './sonic-path.ts';
import './github-cache.ts';
import './github.ts';
import './cursor-sdk.ts';
import './cursor-auth.ts';
import './opencode-sdk.ts';
import './opencode-runtime.ts';
import './claude-sdk.ts';
import './antigravity-runtime.ts';
import './codex-runtime.ts';
import './harness.ts';
import './agents.ts';
import './usage.ts';
import './terminal.ts';
import './subagent.ts';
import './renders.ts';
import './replay.ts';
import './composer.ts';
import './cursor.ts';
import './opencode.ts';
import './pictures.ts';
import './favicon.ts';
import './claude.ts';
import './antigravity.ts';
import './codex.ts';
import './limits.ts';
import './durable.ts';
import './providers.ts';
import './format.ts';
import './services.ts';
import './threads.ts';
import './bridge.ts';

// Started here, after every module has loaded.
main().catch((err: unknown) => {console.error((err as Error).message); process.exitCode = 1;});
