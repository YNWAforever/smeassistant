import { createServer } from 'node:http';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';

import { assertLocalOrigin, closeLocalServer, listen } from './safety';

type Link = { email: string; callbackURL: string; expires: number };
type FixtureFault = 'binding' | 'mapping' | 'revoked' | 'upstream' | 'cancelled' | null;
type Session = { email: string; subject: string; fault: FixtureFault; expires: number };
type GoogleVerifier = { email: string; callbackURL: string; expires: number; fault: FixtureFault };

function validFixtureEmail(value: unknown): value is string {
 return typeof value === 'string' && /^[^\s@]+@acceptance\.test$/.test(value);
}

export async function startIdentityServer(app: string, secret: string) {
 assertLocalOrigin(app);
 const links = new Map<string, Link>();
 const codes = new Map<string, { otp: string; expires: number; attempts: number }>();
 const sessions = new Map<string, Session>();
 const verifiers = new Map<string, GoogleVerifier>();
 const messages: { ID: string; To: { Address: string }[]; HTML: string; Text: string }[] = [];
 let selectedGoogleEmail: string | null = null;
 let nextFault: FixtureFault = null;
 let completionHold: Promise<void> | null = null;
 let releaseCompletionHold: (() => void) | null = null;
 let stopping: Promise<void> | undefined;
 const releaseHeldCompletion = () => {
  const release = releaseCompletionHold;
  completionHold = null;
  releaseCompletionHold = null;
  release?.();
 };
 const session = (email: string, fault: FixtureFault = null): Session => ({
  email, subject: `fixture:${email}`, fault, expires: Date.now() + 24 * 60 * 60_000,
 });

 const server = createServer(async (req, res) => {
  const json = (value: unknown, status = 200, headers: Record<string, string> = {}) => {
   if (res.destroyed || stopping) return;
   res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(value));
  };
  const redirect = (location: string) => res.writeHead(303, { location }).end();
  const requestOrigin = () => req.headers['x-fixture-origin'];
  const controller = () => req.headers.authorization === `Bearer ${secret}` && requestOrigin() === app;
  const read = async (): Promise<Record<string, unknown>> => {
   const chunks: Buffer[] = [];
   for await (const chunk of req) chunks.push(Buffer.from(chunk));
   const raw = Buffer.concat(chunks).toString();
   return raw ? JSON.parse(raw) as Record<string, unknown> : {};
  };
  const safeCallback = (value: unknown): URL | null => {
   try {
    const callback = new URL(String(value));
    return callback.origin === app && callback.pathname === '/auth/callback' ? callback : null;
   } catch { return null; }
  };
  try {
   if (req.method === 'GET' && req.url === '/api/v1/messages') return json({ messages: [...messages].reverse() });
   if (req.method === 'GET' && req.url?.startsWith('/api/v1/message/')) return json(messages.find(message => message.ID === req.url!.split('/').pop()) ?? {});
   if (req.method === 'GET' && req.url?.startsWith('/google/authorize')) {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const verifier = url.searchParams.get('verifier') ?? '';
    const entry = verifiers.get(verifier);
    if (!entry || entry.expires <= Date.now()) return json({ error: 'invalid_verifier' }, 401);
    if (entry.fault === 'cancelled') {
     const callback = new URL(entry.callbackURL);
     callback.searchParams.set('error', 'access_denied');
     return redirect(callback.href);
    }
    const callback = new URL(entry.callbackURL);
    callback.searchParams.set('neon_auth_session_verifier', verifier);
    return redirect(callback.href);
   }
   if (!controller()) return json({ error: 'unauthorized' }, 401);
   const body = await read();
   if (req.url === '/send-code') {
    if (!validFixtureEmail(body.email)) return json({ error: 'unsafe_fixture_recipient' }, 400);
    // Model Better Auth's documented default rotate contract, not live managed configuration.
    const previous = codes.get(body.email)?.otp;
    let otp: string;
    do { otp = randomInt(0, 1_000_000).toString().padStart(6, '0'); } while (otp === previous);
    codes.set(body.email, { otp, expires: Date.now() + 60_000, attempts: 0 });
    messages.push({ ID: randomUUID(), To: [{ Address: body.email }], HTML: `<p>Local sign-in code: <strong>${otp}</strong></p>`, Text: otp });
    return json({ ok: true });
   }
   if (req.url === '/verify-code') {
    if (!validFixtureEmail(body.email)) return json({ error: 'invalid_code' }, 401);
    const entry = codes.get(body.email);
    if (!entry || entry.expires <= Date.now() || entry.attempts >= 3) {
     codes.delete(body.email);
     return json({ error: 'invalid_code' }, 401);
    }
    entry.attempts++;
    if (entry.otp !== body.otp) return json({ error: 'invalid_code' }, 401);
    codes.delete(body.email);
    const token = randomBytes(32).toString('base64url');
    const identity = session(body.email);
    sessions.set(token, identity);
    return json({ token, email: body.email, expiresAt: new Date(identity.expires).toISOString() });
   }
   if (req.url === '/send') {
    const callback = safeCallback(body.callbackURL);
    if (!callback || !validFixtureEmail(body.email)) return json({ error: 'unsafe_fixture_recipient_or_callback' }, 400);
    const code = randomBytes(32).toString('base64url');
    links.set(code, { email: body.email, callbackURL: callback.href, expires: Date.now() + 60_000 });
    const link = `${app}/api/auth/verify?token=${code}`;
    messages.push({ ID: randomUUID(), To: [{ Address: body.email }], HTML: `<a href="${link}">Local contract sign-in</a>`, Text: link });
    return json({ ok: true });
   }
   if (req.url === '/redeem') {
    const link = links.get(String(body.code ?? ''));
    links.delete(String(body.code ?? ''));
    if (!link || link.expires <= Date.now()) return json({ error: 'invalid_token' }, 401);
    const token = randomBytes(32).toString('base64url');
    sessions.set(token, session(link.email));
    return json({ token, callbackURL: link.callbackURL });
   }
   if (req.url === '/google/start') {
    const callback = safeCallback(body.callbackURL);
    const email = selectedGoogleEmail;
    if (!callback || !email) return json({ error: 'fixture_google_account_missing' }, 400);
    const verifier = randomBytes(32).toString('base64url');
    verifiers.set(verifier, { email, callbackURL: callback.href, expires: Date.now() + 60_000, fault: nextFault });
    nextFault = null;
    return json({ url: `${(await listenUrl())}/google/authorize?verifier=${encodeURIComponent(verifier)}`, redirect: true });
   }
   if (req.url === '/google/exchange') {
    const verifier = String(body.verifier ?? '');
    const entry = verifiers.get(verifier);
    verifiers.delete(verifier);
    if (!entry || entry.expires <= Date.now() || entry.fault === 'cancelled') return json({ error: 'invalid_verifier' }, 401);
    const token = randomBytes(32).toString('base64url');
    sessions.set(token, session(entry.email, entry.fault));
    return json({ token });
   }
   if (req.url === '/session') {
    const hold = completionHold;
    if (hold) await hold;
    if (res.destroyed || stopping) return;
    const identity = sessions.get(String(body.token ?? ''));
    if (!identity || identity.fault === 'revoked' || identity.expires <= Date.now()) {
     sessions.delete(String(body.token ?? ''));
     return json(null);
    }
    if (identity.fault === 'upstream') return json({ error: 'fixture_upstream_unavailable' }, 503);
    return json({ email: identity.email, subject: identity.subject, provider: 'neon', verified: true, fixtureFault: identity.fault });
   }
   if (req.url === '/revoke') { sessions.delete(String(body.token ?? '')); return json({ ok: true }); }
   if (req.url === '/test/expire-code') {
    if (!validFixtureEmail(body.email)) return json({ error: 'invalid_fixture_account' }, 400);
    const entry = codes.get(body.email);
    if (!entry) return json({ error: 'fixture_code_missing' }, 409);
    entry.expires = 0;
    return json({ ok: true });
   }
   if (req.url === '/test/expire-sessions') {
    if (!validFixtureEmail(body.email)) return json({ error: 'invalid_fixture_account' }, 400);
    for (const identity of sessions.values()) if (identity.email === body.email) identity.expires = 0;
    return json({ ok: true });
   }
   if (req.url === '/test/google-account') {
    if (!validFixtureEmail(body.email)) return json({ error: 'invalid_fixture_account' }, 400);
    selectedGoogleEmail = body.email;
    return json({ ok: true });
   }
   if (req.url === '/test/fault') {
    const fault = body.fault;
    if (fault !== null && !['binding', 'mapping', 'revoked', 'upstream', 'cancelled'].includes(String(fault))) return json({ error: 'invalid_fixture_fault' }, 400);
    nextFault = fault as FixtureFault;
    return json({ ok: true });
   }
   if (req.url === '/test/completion-hold') {
    if (completionHold) return json({ error: 'completion_hold_active' }, 409);
    completionHold = new Promise<void>(resolve => { releaseCompletionHold = resolve; });
    return json({ ok: true });
   }
   if (req.url === '/test/completion-release') {
    if (!completionHold || !releaseCompletionHold) return json({ error: 'completion_hold_missing' }, 409);
    releaseHeldCompletion();
    return json({ ok: true });
   }
   return json({ error: 'not_found' }, 404);
  } catch { return json({ error: 'invalid_request' }, 400); }
 });
 const url = await listen(server);
 async function listenUrl() { return url; }
 return {
  url,
  expireLink(link: string) {
   const target = new URL(link);
   if (target.origin !== app) throw new Error('unsafe_fixture_link');
   const entry = links.get(target.searchParams.get('token') ?? '');
   if (!entry) throw new Error('fixture_link_missing');
   entry.expires = 0;
  },
  stop() {
   if (stopping) return stopping;
   stopping = closeLocalServer(server);
   releaseHeldCompletion();
   return stopping;
  },
 };
}
