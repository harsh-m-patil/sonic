'use strict';
// Whether GitHub has a newer Sonic. Android installs it, so this only says where it is.
import {attempt, decodeJson, fail, objectWith} from './sonic-path.ts';

const RELEASES = 'https://github.com/harsh-m-patil/sonic/releases/';
export const latestRelease = Effect.gen(function*() {
  const response = yield* attempt(stopped => fetch('https://api.github.com/repos/harsh-m-patil/sonic/releases/latest', {
    signal: AbortSignal.any([stopped, AbortSignal.timeout(20_000)]), headers: {Accept: 'application/vnd.github+json', 'User-Agent': 'Sonic'}})).pipe(
    Effect.catch(err => fail('Could not reach GitHub. Check your connection and try again.', err)));
  if (!response.ok) return yield* fail(`GitHub could not say which version is the latest (${response.status}).`);
  const release = yield* attempt(() => response.text()).pipe(Effect.flatMap(decodeJson(objectWith({tag_name: Schema.String, html_url: Schema.String}))),
    Effect.catch(err => fail('GitHub’s answer could not be read.', err)));
  const version = /^v?(\d+\.\d+\.\d+)/.exec(release.tag_name)?.[1];
  if (!version || !release.html_url.startsWith(RELEASES)) return yield* fail('GitHub’s answer could not be read.');
  return {version, url: release.html_url, body: typeof release.body === 'string' ? release.body.slice(0, 8000) : ''};
});
