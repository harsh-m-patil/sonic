const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('web, launcher and notification icons share the Inbox mark', () => {
  const mark = read('android/assets/index.html').match(/<symbol id="mark"[^>]*><path[^>]* d="([^"]+)"/)[1];
  assert.equal(read('android/res/values/branding.xml').match(/<string name="sonic_path"[^>]*>([^<]+)</)[1], mark);
  assert.equal(read('site/public/sonic.svg').match(/ d="([^"]+)"/)[1], mark);
  for (const name of ['sonic_foreground', 'notify']) {
    const drawable = read(`android/res/drawable/${name}.xml`);
    assert.match(drawable, /android:pathData="@string\/sonic_path"/);
    assert.match(drawable, /android:fillColor="#(?:F4F4F4|FFFFFFFF)"/);
  }
  assert.match(read('android/res/drawable/sonic.xml'), /<monochrome android:drawable="@drawable\/sonic_foreground"/);
});

test('alpha has its own app identity and optional Termux runtime permission', () => {
  const alpha = read('android/standalone/AndroidManifest.xml');
  assert.match(alpha, /package="dev\.pipocket\.alpha"/);
  assert.match(alpha, /android:label="@string\/alpha_app_name"/);
  assert.match(alpha, /android:icon="@drawable\/sonic_alpha"/);
  assert.match(alpha, /com\.termux\.permission\.RUN_COMMAND/);
  assert.match(alpha, /<package android:name="com\.termux" \/>/);
  assert.match(read('android/res/values/branding.xml'), /name="alpha_app_name"[^>]*>sonic-alpha</);
  assert.match(read('android/res/drawable/sonic_alpha.xml'), /<monochrome android:drawable="@drawable\/sonic_alpha_foreground"/);
  assert.match(read('android/res/drawable/sonic_alpha_foreground.xml'), /android:pathData="@string\/sonic_path"/);
  const original = read('android/AndroidManifest.xml');
  assert.match(original, /package="dev\.pipocket\.app"/);
  assert.match(original, /android:icon="@drawable\/sonic"/);
  assert.match(original, /android:label="@string\/app_name"/);
});

test('app badges use theme-aware monochrome colors', () => {
  const css = read('android/assets/style.css');
  for (const selector of ['.logo', '#projects #disconnect svg']) {
    const rule = css.slice(css.indexOf(selector + ' {')).split('}')[0];
    assert.match(rule, /color:var\(--bg\);background:var\(--ink\);border-radius:50%/);
  }
  assert.match(css, /\.art use\[href="#mark"\] \{color:var\(--ink\)\}/);
});
