'use strict';
// Whether GitHub has a newer Sonic. Android downloads and installs it, so this only says where it is.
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
  // Without a checksum there is nothing to check the download against, so it is left to the user.
  const asset = (Array.isArray(release.assets) ? release.assets as Record<string, unknown>[] : []).find(item => item?.name === 'Sonic.apk');
  const sha = /^sha256:([0-9a-f]{64})$/.exec(String(asset?.digest))?.[1], url = asset?.browser_download_url, bytes = asset?.size;
  const apk = sha && typeof url === 'string' && url.startsWith(RELEASES+'download/') && Number.isSafeInteger(bytes) ? {url, sha, bytes} : undefined;
  return {version, url: release.html_url, ...(apk && {apk}), body: typeof release.body === 'string' ? release.body.slice(0, 8000) : ''};
});
