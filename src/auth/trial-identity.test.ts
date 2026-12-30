import assert from 'node:assert/strict';
import { get } from 'node:http';
import test from 'node:test';
import { ConfigStore } from '../config/store.js';
import { TokenStore } from './token-store.js';
import { oauthLogin } from './oauth-login.js';
import { ClientApi } from '../client/client-api.js';
import { createLoginCommand, createLogoutCommand } from '../commands/auth.js';
import { withIsolatedDataDir } from '../test-helpers/data-dir.js';

const fixture = { access_token: 'sample-access', refresh_token: 'sample-refresh', user: { id: 'u' } };

test('device restoration cannot use a long-lived account key', async () => {
  await assert.rejects(createLoginCommand().parseAsync(['node', 'ag', '--reauthorize-device', '--api-key', 'example']),
    { code: 'DEVICE_REAUTH_OAUTH_REQUIRED' });
});

test('device restoration forces a fresh sign-in and registers only after exchanging the local callback', async () => {
  await withIsolatedDataDir(async () => {
    const originalFetch = global.fetch;
    const originalRegister = ClientApi.registerDevice;
    const calls: string[] = [];
    try {
      global.fetch = async (input) => {
        assert.equal(new URL(String(input)).pathname, '/oauth/token');
        calls.push('exchange');
        return Response.json({ data: fixture });
      };
      ClientApi.registerDevice = async (token) => {
        assert.equal(token, fixture.access_token);
        calls.push('register');
        return {};
      };
      const user = await oauthLogin((url) => {
        const request = new URL(url);
        assert.equal(request.searchParams.get('prompt'), 'login');
        const callback = new URL(request.searchParams.get('redirect_uri')!);
        assert.equal(callback.hostname, '127.0.0.1');
        callback.searchParams.set('state', request.searchParams.get('state')!);
        callback.searchParams.set('code', 'local-code');
        get(callback, result => result.resume());
      }, async () => {}, true);
      assert.equal(user.id, 'u');
      assert.deepEqual(calls, ['exchange', 'register']);
      assert.equal(TokenStore.getUser()?.id, 'u');
    } finally {
      global.fetch = originalFetch;
      ClientApi.registerDevice = originalRegister;
    }
  });
});

test('region changes never send credentials to a different region, even after refreshing', async () => {
  await withIsolatedDataDir(async () => {
    const original = global.fetch;
    const calls: string[] = [];
    try {
      ConfigStore.set('backend.profile', 'china');
      TokenStore.saveOAuth({ ...fixture, expires_in: 0 });
      global.fetch = async (url) => {
        const endpoint = new URL(String(url));
        assert.equal(endpoint.hostname, 'api-auth.agilebuilder.cn');
        calls.push(endpoint.pathname);
        return Response.json({ success: true, data: fixture });
      };
      ConfigStore.set('backend.profile', 'global');
      assert.equal(await TokenStore.getValidToken(), null);
      assert.deepEqual(calls, []);
      ConfigStore.set('backend.profile', 'china');
      assert.equal(await TokenStore.getValidToken(), fixture.access_token);
      ConfigStore.set('backend.profile', 'global');
      await createLogoutCommand().parseAsync(['node', 'ag']);
      assert.deepEqual(calls, ['/oauth/token', '/oauth/revoke', '/oauth/revoke']);
      TokenStore.saveApiKey('synthetic');
      ConfigStore.set('backend.profile', 'china');
      assert.equal(await TokenStore.getValidToken(), null);
    } finally {
      global.fetch = original;
    }
  });
});

test('an unbound legacy login is cleared without contacting either region', async () => {
  await withIsolatedDataDir(async () => {
    const original = global.fetch;
    let sent = false;
    try {
      const { profile: _ignored, ...legacy } = TokenStore.saveOAuth(fixture);
      TokenStore.save(legacy);
      global.fetch = async () => { sent = true; throw new Error('unexpected request'); };
      assert.equal(await TokenStore.getValidToken(), null);
      await assert.rejects(createLogoutCommand().parseAsync(['node', 'ag']), { code: 'OAUTH_REVOKE_UNCONFIRMED' });
      assert.equal(sent, false);
      assert.equal(TokenStore.load(), null);
    } finally {
      global.fetch = original;
    }
  });
});

test('logout revokes both OAuth credentials on the current client and clears local data', async () => {
  await withIsolatedDataDir(async () => {
    const original = global.fetch;
    const calls: string[] = [];
    try {
      TokenStore.saveOAuth(fixture);
      global.fetch = async (input, init) => {
        assert.equal(new URL(String(input)).pathname, '/oauth/revoke');
        const body = JSON.parse(String(init?.body));
        assert.equal(body.client_id, 'agilebuilder-cli');
        calls.push(body.token_type_hint);
        return Response.json({ success: true });
      };
      await createLogoutCommand().parseAsync(['node', 'ag']);
      assert.deepEqual(calls.sort(), ['access_token', 'refresh_token']);
      assert.equal(TokenStore.load(), null);
      TokenStore.saveOAuth(fixture);
      global.fetch = async () => { throw new Error('offline'); };
      await assert.rejects(createLogoutCommand().parseAsync(['node', 'ag']), { code: 'OAUTH_REVOKE_UNCONFIRMED' });
      assert.equal(TokenStore.load(), null);
    } finally {
      global.fetch = original;
    }
  });
});
