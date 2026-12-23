import { createHash, createPublicKey, randomBytes, randomUUID, timingSafeEqual, verify } from 'node:crypto';
import { Issue, readJson, saveJson } from './runtime.mjs';

export const appName = 'Reviewer-Owl-Portable';
export const api = 'https://api.openai.com/v1';
const issuer = 'https://auth.openai.com';
const plan = 'chatgpt.tokens.use.direct';
const scopes = `openid profile email offline_access resource.invoke ${plan}`;
export const secret = () => randomBytes(32).toString('base64url');
export const sha = (value) => createHash('sha256').update(value).digest('base64url');

export function equalSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const first = Buffer.from(a);
  const second = Buffer.from(b);
  return first.length === second.length && timingSafeEqual(first, second);
}

async function identity(fetcher, token, audience, nonce) {
  const parts = String(token ?? '').split('.');
  if (parts.length !== 3 || parts.some((part) => !/^[\w-]+$/u.test(part))) {
    throw new Issue('登入回覆缺少有效的帳號資料。');
  }
  const [header, payload, signature] = parts;
  const hints = JSON.parse(Buffer.from(header, 'base64url'));
  if (hints.alg !== 'RS256' || typeof hints.kid !== 'string' || hints.crit) throw new Issue('登入簽章格式有誤。');
  const keys = await fetcher(`${issuer}/.well-known/jwks.json`, { redirect: 'error', signal: AbortSignal.timeout(15_000) });
  if (!keys.ok) throw new Issue('無法取得 OpenAI 的登入驗證資料。', 502);
  const jwk = (await keys.json()).keys?.find((key) => key.kid === hints.kid && key.kty === 'RSA'
    && (!key.alg || key.alg === 'RS256') && (!key.use || key.use === 'sig'));
  if (!jwk || !verify('RSA-SHA256', Buffer.from(`${header}.${payload}`),
    createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(signature, 'base64url'))) throw new Issue('登入簽章驗證失敗。');
  const claims = JSON.parse(Buffer.from(payload, 'base64url'));
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  const now = Date.now() / 1000;
  if (claims.iss !== issuer || !audiences.includes(audience)
    || ((audiences.length > 1 || claims.azp !== undefined) && claims.azp !== audience)
    || typeof claims.sub !== 'string' || !claims.sub || !Number.isFinite(claims.exp) || claims.exp <= now
    || !Number.isFinite(claims.iat) || claims.iat > now + 60
    || (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > now + 60))
    || !equalSecret(claims.nonce, nonce)) throw new Issue('登入回覆的帳號驗證未通過。');
  return sha(claims.sub);
}

export async function createAuth(file, fetcher = fetch) {
  let installation = await readJson(file, null);
  if (!installation) {
    installation = { hostId: `urn:uuid:${randomUUID()}` };
    await saveJson(file, installation);
  }
  let attempt;
  let exchanging = false;
  let connection;
  let problem = '';

  function session() {
    if (!connection || connection.expires <= Date.now()) throw new Issue('請登入 ChatGPT 並授權使用訂閱額度。', 401);
    return connection;
  }

  return {
    session,
    status: () => ({ connected: Boolean(connection && connection.expires > Date.now()), problem }),
    start(origin) {
      if (exchanging) throw new Issue('登入正在完成，請稍候。', 409);
      const verifier = secret();
      attempt = { state: secret(), nonce: secret(), verifier, clientId: installation.clientId, expires: Date.now() + 600_000 };
      problem = '';
      const authorize = new URL(`${issuer}/api/accounts/authorize`);
      authorize.search = new URLSearchParams({ client_id: attempt.clientId ?? 'dynamic_agent_client',
        ext_agent_host_id: installation.hostId, response_type: 'code', redirect_uri: `${origin}/auth/callback`,
        scope: scopes, resource: api, state: attempt.state, nonce: attempt.nonce,
        code_challenge: sha(verifier), code_challenge_method: 'S256' });
      if (!attempt.clientId) authorize.searchParams.set('agent_name_hint', appName);
      return authorize.href;
    },
    async finish(origin, query) {
      const active = attempt;
      if (!active || active.expires <= Date.now() || !equalSecret(active.state, query.get('state'))) {
        throw new Issue('登入連結已失效。請回 Reviewer Owl 重試。');
      }
      attempt = undefined;
      exchanging = true;
      try {
        if (query.has('error')) throw new Issue('登入已取消或未取得訂閱授權。');
        const code = query.get('code');
        const returned = query.get('client_id');
        const clientId = active.clientId ?? returned;
        if (!code || !clientId || (returned && returned !== clientId)) throw new Issue('OpenAI 未傳回可用的授權資料。');
        const response = await fetcher(`${issuer}/api/accounts/oauth/token`, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
          body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: clientId,
            code_verifier: active.verifier, redirect_uri: `${origin}/auth/callback`, resource: api }),
        });
        if (!response.ok) throw new Issue(`OpenAI 未能完成登入（HTTP ${response.status}）。`, 502);
        const token = await response.json();
        const subject = await identity(fetcher, token.id_token, clientId, active.nonce);
        if (installation.subject && !equalSecret(installation.subject, subject)) throw new Issue('請選擇原先授權的帳號。');
        const granted = String(token.scope ?? '').split(/\s+/u);
        if (!granted.includes(plan) || !granted.includes('resource.invoke')) throw new Issue('帳號已驗證，請重新登入並勾選訂閱額度授權。');
        const expires = Date.now() + token.expires_in * 1000;
        if (typeof token.access_token !== 'string' || !token.access_token || token.token_type?.toLowerCase() !== 'bearer'
          || !Number.isFinite(expires) || expires <= Date.now()) throw new Issue('OpenAI 未傳回可用的存取權杖。');
        const saved = { ...installation, clientId, subject };
        await saveJson(file, saved);
        installation = saved;
        connection = { token: token.access_token, expires, owner: sha(`${clientId}:${subject}`) };
        problem = '';
      } catch (error) {
        connection = undefined;
        problem = error instanceof Issue ? error.message : '無法完成 ChatGPT 登入。請確認網路後重試。';
      } finally { exchanging = false; }
    },
    disconnect() {
      if (exchanging) throw new Issue('登入正在完成，請稍候。', 409);
      connection = attempt = undefined;
      problem = '';
    },
    async models() {
      const active = session();
      const response = await fetcher(`${api}/models`, { redirect: 'error', signal: AbortSignal.timeout(20_000),
        headers: { Authorization: `Bearer ${active.token}` } });
      if (response.status === 401 && connection === active) connection = undefined;
      if (connection !== active) throw new Issue('ChatGPT 授權已失效，請重新登入。', 401);
      if (!response.ok) throw new Issue(`無法取得帳號可用模型（HTTP ${response.status}）。`, 502);
      const { models } = await response.json();
      const available = Array.isArray(models) ? models.filter((model) => model?.visibility === 'list'
        && typeof model.slug === 'string' && model.slug.length > 0 && model.slug.length <= 128)
        .map((model) => ({ id: model.slug, label: String(model.display_name || model.slug) })) : [];
      if (!available.length) throw new Issue('這個 ChatGPT 帳號目前沒有可用模型。', 502);
      return available;
    },
  };
}
