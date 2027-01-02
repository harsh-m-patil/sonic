'use strict';
// Routines for agents. Java owns them, checks them, and asks the user before a new or
// changed one runs.

import {askApp} from './renders.ts';
import {fs, path} from './runtime-prelude.ts';
import {fail} from './sonic-path.ts';

export function routineTools(cwd: string, harness: string): SonicTool[] {
  const tool = (name: string, description: string, inputSchema: Record<string, unknown>,
    run: (args: Record<string, unknown>, signal?: AbortSignal) => Effect.Effect<string, Error>): SonicTool => {
    const answer = (isError: boolean, text: string) => ({isError, content: [{type: 'text', text}]});
    return {name, description, inputSchema, call: (args, signal) => Effect.runPromise(run(args || {}, signal).pipe(
      Effect.map(text => answer(false, text)),
      Effect.catch(err => Effect.succeed(answer(true, err.message))),
    ))};
  };
  const ask = (request: SonicEvent, signal?: AbortSignal) => askApp(request, signal).pipe(Effect.map(result => result.text || ''));
  return [
    tool('routine_list', 'List the user’s routines in Sonic: prompts that start a new thread on a schedule. Use it to find the id of one to change.',
      {type: 'object', additionalProperties: false, properties: {}},
      (_args, signal) => ask({kind: 'routine_list'}, signal)),
    tool('routine_save', 'Create a Sonic routine, or change one: a prompt sent to a new thread on a schedule, even while the app is closed. '+
      'Pass id to change one, with only what should differ. A new one needs name, prompt, type and spec. '+
      'The run sees none of this conversation, so the prompt must stand on its own. '+
      'A new or changed routine is saved paused until the user turns it on; say so, and don’t claim it is running.', {
      type: 'object', additionalProperties: false, properties: {
        id: {type: 'string', description: 'Of the routine to change, from routine_list. Leave out to create one.'},
        name: {type: 'string', minLength: 1, maxLength: 80},
        prompt: {type: 'string', minLength: 1, maxLength: 16000},
        type: {type: 'string', enum: ['cron', 'interval', 'once']},
        spec: {type: 'string', description: 'For cron, five fields in the phone’s time zone, such as 0 9 * * 1-5. For interval, minutes, at least 15. For once, local YYYY-MM-DDTHH:MM.'},
        cwd: {type: 'string', description: 'The project folder. Defaults to this one.'},
        harness: {type: 'string', enum: ['pi', 'cursor', 'opencode', 'claude', 'codex', 'antigravity'], description: 'Which agent runs it. Defaults to yours.'},
        approvals: {type: 'string', enum: ['ask', 'edits'], description: 'What runs without asking: nothing but reading, or file edits too. Defaults to edits.'},
        unattended: {type: 'string', enum: ['pause', 'deny'], description: 'When a run needs approval: wait for the user, or deny and carry on. Defaults to pause.'},
        maxPerDay: {type: 'integer', minimum: 1, maximum: 96, description: 'Most runs a day. Defaults to 24.'},
        paused: {type: 'boolean', description: 'true stops it. false asks the user to turn it back on.'},
      },
    }, (args, signal) => Effect.gen(function*() {
      if (!args.id && !(args.name && args.prompt && args.type && args.spec)) return yield* fail('A new routine needs name, prompt, type and spec.');
      if (args.type !== undefined && args.spec === undefined) return yield* fail('Give the spec along with the type.');
      let routine = args;
      if (args.cwd !== undefined) {
        const folder = path.resolve(cwd, String(args.cwd));
        if (!fs.statSync(folder, {throwIfNoEntry: false})?.isDirectory()) return yield* fail('There is no folder at '+folder+'.');
        routine = {...args, cwd: folder};
      }
      return yield* ask({kind: 'routine_save', routine,
        defaults: {cwd, harness, approvals: 'edits', unattended: 'pause', maxPerDay: 24, level: ''}}, signal);
    })),
  ];
}
