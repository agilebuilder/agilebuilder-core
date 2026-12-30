import assert from 'node:assert/strict';
import { get } from 'node:http';
import test from 'node:test';
import { oauthLogin } from './oauth-login.js';

test('OAuth publishes an already listening loopback callback with an OS-assigned port', async () => {
  let callback: URL | undefined;
  const login = oauthLogin((url) => {
    callback = new URL(new URL(url).searchParams.get('redirect_uri')!);
    assert.equal(callback.hostname, '127.0.0.1');
    assert.ok(Number(callback.port) > 0);
    get(`${callback.toString()}?state=wrong&code=test`, res => res.resume()).on('error', () => {});
  }, async () => {});
  await assert.rejects(login, /OAuth state mismatch/);
  assert.ok(callback);
});
