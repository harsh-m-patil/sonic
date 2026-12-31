const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {read} = require('../android/runtime/source.cjs');

// The bridge's folder check is an Effect. Here every path is allowed.
const folderOf = cwd => new Function(read('effect.js')+'\nreturn Effect.succeed;')()(cwd);

// Runs real shells through a stand-in for Termux's login command.
function terminals(t) {
  const prefix = fs.mkdtempSync(path.join(os.tmpdir(), 'terminal-')), bin = path.join(prefix, 'bin');
  fs.mkdirSync(bin);
  for (const name of ['script', 'stty', 'sh']) {
    const real = process.env.PATH.split(':').map(dir => path.join(dir, name)).find(file => fs.existsSync(file));
    fs.symlinkSync(real, path.join(bin, name));
  }
  fs.writeFileSync(path.join(bin, 'login'), `#!${path.join(bin, 'sh')}\nPS1='$ ' exec ${path.join(bin, 'sh')}\n`, {mode: 0o755});
  const events = [], waiting = new Set();
  const send = event => {events.push(event);for (const check of waiting) check();};
  const api = new Function('require', 'process', 'folder', read('runtime-prelude.ts')+read('effect.js')+read('sonic-path.ts')+'\n'+read('terminal.ts')+'\nreturn openTerminals;')(
    require, {env: {...process.env, PREFIX: prefix, HOME: prefix}}, cwd => folderOf(cwd))(send);
  t.after(() => {api.close();fs.rmSync(prefix, {recursive: true, force: true});});
  const text = id => events.filter(e => e.id === id && e.data).map(e => e.data).join('');
  const until = (test, label) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => {waiting.delete(check);reject(Error(`${label}: ${JSON.stringify(events).slice(-500)}`));}, 10_000);
    const check = () => {if (test()) {clearTimeout(timer);waiting.delete(check);resolve();}};
    waiting.add(check);check();
  });
  return {api, events, text, until, cwd: prefix, request: (type, id, props) => api.request({type: 'terminal_'+type, id, ...props})};
}

test('a shell has a real terminal, follows resizes and survives leaving the page', async t => {
  const {request, text, until, events, cwd} = terminals(t);
  request('open', '1', {cwd, cols: 80, rows: 24});
  request('input', '1', {data: 'stty size\r'});
  await until(() => text('1').includes('24 80'), 'size');
  request('resize', '1', {cols: 50, rows: 30});
  // The resize runs beside the shell, so ask until it has landed.
  const ask = setInterval(() => request('input', '1', {data: 'stty size\r'}), 200);
  await until(() => text('1').includes('30 50'), 'resize');
  clearInterval(ask);
  request('input', '1', {data: 'sleep 60\r'});
  await until(() => text('1').includes('sleep 60\r\n'), 'sleep');
  request('input', '1', {data: '\x03'});
  await until(() => /\^C[^]*\$ $/.test(text('1')), 'prompt'); // Ctrl+C discards what was typed before it.
  request('input', '1', {data: 'echo still-$((40+2))\r'});
  await until(() => text('1').includes('still-42'), 'Ctrl+C');
  request('detach', '1');
  request('input', '1', {data: 'exit\r'}); // Too late to count.
  request('open', '2', {cwd, cols: 50, rows: 30});
  assert.match(events.find(e => e.id === '2').data, /still-42/);
  request('input', '2', {data: 'exit\r'});
  await until(() => events.some(e => e.kind === 'terminal_exit' && e.id === '2'), 'exit');
});

test('output waits for a slow page', async t => {
  const {request, text, until, cwd} = terminals(t);
  request('open', '1', {cwd, cols: 80, rows: 24});
  request('input', '1', {data: 'yes | head -n 400000; echo do""ne\r'});
  await until(() => text('1').length > 128_000, 'output');
  await new Promise(resolve => setTimeout(resolve, 500));
  const held = text('1').length;
  assert(held < 400_000, `sent ${held} unread characters`);
  let read = 0;
  const reader = setInterval(() => {const size = text('1').length-read;read += size;if (size) request('ack', '1', {size});}, 5);
  await until(() => text('1').includes('done\r\n'), 'the rest').finally(() => clearInterval(reader));
});

test('sizes are checked before they reach a command', t => {
  const {request, cwd} = terminals(t);
  assert.throws(() => request('open', '1', {cwd, cols: '80; id', rows: 24}), /Invalid terminal size/);
});
