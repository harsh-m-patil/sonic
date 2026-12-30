'use strict';
// One login shell per folder, on a real terminal so colors, Ctrl+C and full-screen
// programs work. Node can't create a PTY, so `script` from util-linux does.
import {folder} from './bridge.ts';
import {execFile, path, spawn} from './runtime-prelude.ts';
import {attemptSync, fail, trapped} from './sonic-path.ts';

const TERMINAL_HISTORY = 200_000, TERMINAL_UNREAD = 128_000;

export function openTerminals(send: Emit) {
  const shells = new Map<string, TerminalShell>(); // By folder. They keep running while the page is closed.
  const bin = path.join(process.env.PREFIX!, 'bin');
  let view: TerminalView | null = null; // The one shell on screen: {id, shell, unread, pending, timer}.

  const checkSize = (cols: number, rows: number) => Effect.gen(function*() {
    for (const n of [cols, rows]) if (!Number.isInteger(n) || n < 1 || n > 1000) return yield* fail('Invalid terminal size.');
    return {cols, rows};
  }).pipe(trapped);
  function flush() {
    const {id, pending} = view!;
    view!.timer = null;view!.pending = '';
    if (pending) send({kind: 'terminal', id, data: pending});
  }
  function start(cwd: string, size: {cols: number; rows: number}): TerminalShell {
    const setup = `stty sane cols ${size.cols} rows ${size.rows}; tty >&3; exec 3>&-; exec "$PREFIX/bin/login"`;
    const child = spawn(path.join(bin, 'script'), ['-qfc', setup, '/dev/null'], {
      cwd, stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
      // `script` runs the setup with $SHELL, which may not be a POSIX shell. login sets it again.
      env: {...process.env, SHELL: path.join(bin, 'sh'), TERM: 'xterm-256color', COLORTERM: 'truecolor'}
    });
    const shell: TerminalShell = {cwd, child, size, applied: size, history: '', tty: ''};
    shells.set(cwd, shell);
    const read = (data: string) => {
      shell.history += data;
      if (shell.history.length > 2*TERMINAL_HISTORY) {
        const recent = shell.history.slice(-TERMINAL_HISTORY);
        shell.history = recent.slice(recent.indexOf('\n')+1); // Don't start inside an escape sequence.
      }
      if (view?.shell !== shell) return;
      view.pending += data;view.unread += data.length;
      view.timer ||= setTimeout(flush, 8);
      if (view.unread > TERMINAL_UNREAD) child.stdout!.pause(); // Until the page catches up.
    };
    for (const stream of [child.stdout!, child.stderr!]) {stream.setEncoding('utf8');stream.on('data', read);}
    child.stdio[3]!.on('data', (data: string) => {shell.tty += data;if (shell.tty.endsWith('\n')) resize(shell);});
    for (const stream of child.stdio) stream!.on('error', () => {}); // Closed first when the shell exits.
    let ended = false;
    const end = (error?: string) => {
      if (ended) return;
      ended = true;shells.delete(cwd);
      if (view?.shell !== shell) return;
      clearTimeout(view.timer as NodeJS.Timeout);flush();
      send({kind: 'terminal_exit', id: view.id, error});
      view = null;
    };
    child.once('error', (err: BridgeProcessError) => end(err.code === 'ENOENT' ? 'Run “pkg install util-linux” in Termux first.' : err.message));
    child.once('close', () => end());
    return shell;
  }
  // Setting the size on the terminal itself also signals the program in it.
  const stty = (shell: TerminalShell, {cols, rows}: {cols: number; rows: number}) => Effect.callback<void>(resume => {
    execFile(path.join(bin, 'stty'), ['-F', shell.tty.trim(), 'cols', String(cols), 'rows', String(rows)], () => resume(Effect.void));
  });
  // One at a time per shell, ending on the latest size asked for.
  const applySize = (shell: TerminalShell) => Effect.gen(function*() {
    shell.resizing = true;
    while (shell.applied !== shell.size && shells.get(shell.cwd) === shell) {
      const size = shell.size;
      yield* stty(shell, size);
      shell.applied = size;
    }
  }).pipe(Effect.ensuring(Effect.sync(() => {shell.resizing = false;})));
  function resize(shell: TerminalShell) {
    if (!shell.resizing && shell.tty.endsWith('\n')) Effect.runFork(applySize(shell));
  }
  function detach() {
    if (!view) return;
    clearTimeout(view.timer as NodeJS.Timeout);
    view.shell.child.stdout!.resume();view = null;
  }
  const actions: Record<string, (req: BridgeRequest) => Effect.Effect<void, Error>> = {
    terminal_open: ({id, cwd, cols, rows}) => Effect.gen(function*() {
      const size = yield* checkSize(cols!, rows!), opened = yield* folder(cwd!);
      detach();
      const shell = shells.get(opened) || start(opened, size);
      view = {id, shell, unread: 0, pending: '', timer: null};
      send({kind: 'terminal', id, replay: true, data: shell.history});
      shell.size = size;resize(shell);
    }),
    terminal_input: ({data}) => attemptSync(() => {if (typeof data === 'string') view!.shell.child.stdin!.write(data);}),
    terminal_resize: ({cols, rows}) => Effect.gen(function*() {
      view!.shell.size = yield* checkSize(cols!, rows!);
      resize(view!.shell);
    }),
    terminal_ack: ({size}) => attemptSync(() => {
      view!.unread -= size!;
      if (view!.unread < TERMINAL_UNREAD/2) view!.shell.child.stdout!.resume();
    }),
    terminal_detach: () => Effect.sync(detach),
  };
  return {
    handles: (type: string) => Object.hasOwn(actions, type),
    request(req: BridgeRequest) {
      // Late requests for a shell that just exited or left the screen are harmless.
      if (req.type === 'terminal_open' || view?.id === req.id) Effect.runSync(actions[req.type](req));
    },
    // Closing the terminal hangs up whatever runs in it.
    close() {detach();for (const {child} of shells.values()) child.kill('SIGKILL');}
  };
}
