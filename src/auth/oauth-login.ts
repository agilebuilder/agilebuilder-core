import http from 'node:http';
import { URL } from 'node:url';
import open from 'open';
import { ClientApi } from '../client/client-api.js';
import { AppError } from '../errors/app-error.js';
import { getBackendEndpoints, getResolvedBackendProfile } from '../client/backend.js';
import { generatePKCE, generateState } from './pkce.js';
import { TokenStore } from './token-store.js';
import type { OAuthTokenResponse, UserInfo } from './types.js';

const OAUTH_CLIENT_ID = 'agilebuilder-cli';
const CALLBACK_HOST = '127.0.0.1';

async function exchangeCode(input: {
  profile: ReturnType<typeof getResolvedBackendProfile>;
  code: string;
  codeVerifier: string;
  redirectUri: string;
}): Promise<OAuthTokenResponse> {
  const response = await fetch(`${getBackendEndpoints(input.profile).ssoApiUrl}/oauth/token`, {
    method: 'POST', redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'authorization_code',
      code: input.code,
      client_id: OAUTH_CLIENT_ID,
      redirect_uri: input.redirectUri,
      code_verifier: input.codeVerifier,
    }),
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    throw new AppError({
      code: `HTTP_${response.status}`,
      message: await response.text(),
      category: 'auth',
    });
  }

  const raw = await response.json() as Record<string, unknown>;
  return (raw.data || raw) as OAuthTokenResponse;
}

function html(message: string): string {
  return `<!doctype html><meta charset="utf-8"><title>AgileBuilder</title><body style="font-family:sans-serif;padding:32px">${message}</body>`;
}

export async function oauthLogin(onAuthUrl?: (url: string) => void, openBrowser: (url: string) => Promise<unknown> = open, reauthorizeDevice = false): Promise<UserInfo> {
  const profile = getResolvedBackendProfile();
  let redirectUri = '';
  const pkce = generatePKCE();
  const state = generateState();
  return await new Promise<UserInfo>((resolve, reject) => {
    let settled = false;
    const server = http.createServer(async (req, res) => {
      if (settled) return;
      const reqUrl = new URL(req.url || '/', redirectUri);
      if (reqUrl.pathname !== '/callback') {
        res.writeHead(404);
        res.end();
        return;
      }

      const returnedState = reqUrl.searchParams.get('state');
      const code = reqUrl.searchParams.get('code');
      const error = reqUrl.searchParams.get('error_description') || reqUrl.searchParams.get('error');
      try {
        if (error) throw new Error(error);
        if (returnedState !== state) throw new Error('OAuth state mismatch.');
        if (!code) throw new Error('OAuth code is missing.');
        const token = await exchangeCode({ profile, code, codeVerifier: pkce.codeVerifier, redirectUri });
        if (profile !== getResolvedBackendProfile()) {
          throw new AppError({ code: 'REGION_CHANGED', message: 'Region changed during sign-in. Please log in again.', category: 'auth' });
        }
        if (reauthorizeDevice) {
          if (!token.access_token) throw new Error('OAuth access token was not issued.');
          try {
            await ClientApi.registerDevice(token.access_token);
          } catch {
            throw new AppError({ code: 'DEVICE_REAUTH_FAILED',
              message: 'Device reauthorization failed. Sign in again using the original account.', category: 'auth' });
          }
        }
        const auth = TokenStore.saveOAuth(token, profile);
        settled = true;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html('AgileBuilder login succeeded. You can close this window.'));
        server.close();
        resolve(auth.user);
      } catch (caught) {
        settled = true;
        const message = caught instanceof Error ? caught.message : String(caught);
        console.error(`OAuth callback error: ${message}`);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html(`AgileBuilder login failed: ${message}`));
        server.close();
        reject(caught);
      }
    });

    server.once('error', (error) => {
      if (!settled) {
        settled = true;
        reject(new AppError({ code: 'OAUTH_PORT_UNAVAILABLE', message: `Could not start OAuth callback listener: ${error.message}`, category: 'auth' }));
      }
    });
    server.listen(0, CALLBACK_HOST, async () => {
      try {
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('OAuth callback listener has no TCP port.');
        redirectUri = `http://${CALLBACK_HOST}:${address.port}/callback`;
        const authUrl = new URL(`${getBackendEndpoints(profile).ssoWebUrl}/oauth/authorize`);
        authUrl.searchParams.set('client_id', OAUTH_CLIENT_ID);
        authUrl.searchParams.set('redirect_uri', redirectUri);
        authUrl.searchParams.set('response_type', 'code');
        authUrl.searchParams.set('state', state);
        if (reauthorizeDevice) authUrl.searchParams.set('prompt', 'login');
        authUrl.searchParams.set('code_challenge', pkce.codeChallenge);
        authUrl.searchParams.set('code_challenge_method', pkce.codeChallengeMethod);
        onAuthUrl?.(authUrl.toString());
        try {
          await openBrowser(authUrl.toString());
        } catch {
          // Manual URL is already printed by caller.
        }
      } catch (error) {
        settled = true;
        server.close();
        reject(error);
      }
    });

    setTimeout(() => {
      if (!settled) {
        settled = true;
        server.close();
        reject(new AppError({ code: 'OAUTH_TIMEOUT', message: 'OAuth login timed out.', category: 'auth' }));
      }
    }, 180_000).unref();
  });
}
