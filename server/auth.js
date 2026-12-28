import { createHash, createHmac, timingSafeEqual, randomBytes } from 'node:crypto';

const digest = value => createHash('sha256').update(String(value || '')).digest();
export const equal = (a, b) => timingSafeEqual(digest(a), digest(b));
const cookieName = 'orion_session';
const sessionDuration = 7 * 24 * 60 * 60 * 1000;

export function createAuth(config, store) {
  const attempts = new Map();
  const revoked = new Map();
  const sign = text => createHmac('sha256', config.cookieSecret).update(text).digest('base64url');
  const options = { httpOnly: true, sameSite: 'strict', secure: config.secureCookie, path: '/', maxAge: sessionDuration };
  const readCookie = req => {
    const value = (req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
    if (!value) return null;
    const [text, signature] = value.split('.');
    if (!signature || !equal(signature, sign(text))) return null;
    try {
      const payload = JSON.parse(Buffer.from(text, 'base64url').toString());
      if (payload.exp < Date.now() || payload.username !== config.username || revoked.has(payload.nonce) || store?.get('revoked_tokens', payload.nonce)) return null;
      // Rotating the password also invalidates old cookies.
      if (!equal(payload.version, sign(config.password))) return null;
      return payload;
    } catch { return null; }
  };
  const key = req => req.headers['x-api-key'] || (/^Bearer /i.test(req.headers.authorization || '') ? req.headers.authorization.slice(7) : null);
  function cors(req, res, next) {
    const origin = req.headers.origin;
    if (origin && (config.corsOrigins.includes('*') || config.corsOrigins.includes(origin))) {
      res.set('Access-Control-Allow-Origin', config.corsOrigins.includes('*') ? '*' : origin);
      res.vary('Origin');
      res.set('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
      res.set('Access-Control-Allow-Headers', 'Content-Type,Authorization,X-API-Key,Last-Event-ID');
      res.set('Access-Control-Max-Age', '600');
    }
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  }
  function sameOrigin(req) {
    if (!req.headers.origin) return true;
    try { return new URL(req.headers.origin).host === req.headers.host; } catch { return false; }
  }
  function authenticate(req, res, next) {
    const apiKey = key(req);
    if (apiKey) {
      if (!equal(apiKey, config.apiKey)) return res.status(401).json({ error: 'Invalid API key' });
      req.auth = { username: config.username, method: 'api-key' };
      return next();
    }
    const payload = readCookie(req);
    if (!payload) return res.status(401).json({ error: 'Authentication required' });
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !sameOrigin(req)) return res.status(403).json({ error: 'Cross-origin browser mutations require API key authentication' });
    req.auth = { username: payload.username, method: 'cookie' };
    next();
  }
  function login(req, res) {
    if (!sameOrigin(req)) return res.status(403).json({ error: 'Sign in from the Orion site' });
    const ip = req.socket.remoteAddress;
    const time = Date.now();
    for (const [k, entry] of attempts) if (entry.until < time) attempts.delete(k);
    const attempt = attempts.get(ip) || { count: 0, until: time + 15 * 60 * 1000 };
    if (attempt.count >= 10) return res.status(429).json({ error: 'Too many login attempts. Try again in 15 minutes.' });
    if (!equal(req.body?.username, config.username) || !equal(req.body?.password, config.password)) {
      attempt.count++; attempts.set(ip, attempt);
      return res.status(401).json({ error: 'Incorrect username or password' });
    }
    attempts.delete(ip);
    const payload = Buffer.from(JSON.stringify({ username: config.username, exp: time + sessionDuration, nonce: randomBytes(24).toString('hex'), version: sign(config.password) })).toString('base64url');
    res.cookie(cookieName, `${payload}.${sign(payload)}`, options).json({ username: config.username });
  }
  function logout(req, res) {
    for (const [nonce, exp] of revoked) if (exp < Date.now()) revoked.delete(nonce);
    const payload = readCookie(req);
    if (payload) {
      revoked.set(payload.nonce, payload.exp);
      if (store) {
        for (const token of store.all('revoked_tokens')) if (token.exp < Date.now()) store.delete('revoked_tokens', token.id);
        store.put('revoked_tokens', { id: payload.nonce, exp: payload.exp });
      }
    }
    res.clearCookie(cookieName, { ...options, maxAge: undefined }).json({ ok: true });
  }
  return { cors, authenticate, login, logout };
}
