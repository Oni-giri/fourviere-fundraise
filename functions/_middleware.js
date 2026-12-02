/*
 * Password gate for the whole site (Cloudflare Pages Function middleware).
 *
 * Every request — pages, JS, assets — goes through here first.
 *   - valid signed cookie  → the request continues to the static site
 *   - otherwise            → a small login page (401)
 *   - POST /__login        → checks the shared password, sets the cookie, redirects back
 *   - GET  /logout         → clears the cookie
 *
 * Configure two encrypted environment variables in the Pages project (Settings → Variables and Secrets):
 *   SITE_PASSWORD  the shared password given to reviewers
 *   AUTH_SECRET    a long random string used to sign the cookie (rotate it to log everyone out)
 * If either is missing the gate fails closed.
 */
const COOKIE = '__Host-fv_auth'; // __Host- prefix: Secure, Path=/, no Domain, cannot be set by subdomains
const MAX_AGE = 60 * 60 * 24 * 30; // 30 days
const enc = new TextEncoder();

const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function hmac(secret, data) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

async function makeToken(secret) {
  const exp = Math.floor(Date.now() / 1000) + MAX_AGE;
  return `${exp}.${await hmac(secret, `v1.${exp}`)}`;
}

async function validToken(token, secret) {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [exp, sig] = parts;
  if (!exp || !sig || !/^\d+$/.test(exp) || Number(exp) < Date.now() / 1000) return false;
  return safeEqual(sig, await hmac(secret, `v1.${exp}`));
}

function readCookie(request, name) {
  const header = request.headers.get('Cookie') || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}

// only paths on this site are allowed as a redirect target: resolve with the URL parser browsers use
// (it drops tabs/newlines, so "/\t/evil.com" becomes //evil.com) and keep the result only if it stays same-origin
function safeNext(n, origin) {
  if (typeof n !== 'string' || !n.startsWith('/') || /[\u0000-\u001f\u007f]/.test(n)) return '/';
  try {
    const u = new URL(n, origin);
    return u.origin === origin ? u.pathname + u.search + u.hash : '/';
  } catch {
    return '/';
  }
}
const NOINDEX = 'noindex, nofollow';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function loginPage(next, error) {
  const html = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow">
<title>Accès réservé · Notre-Dame de Fourvière</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@500;600&family=Barlow:wght@400;600&family=Playfair+Display:ital@1&display=swap">
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#F7F9FC;font:16px/1.5 Barlow,system-ui,sans-serif;color:#333;padding:16px}
main{width:100%;max-width:400px;background:#fff;border:1px solid #E5E7EB;border-top:4px solid #2382C8;padding:32px 28px}
.logo{display:flex;align-items:center;gap:12px;margin-bottom:24px}.t{font-family:'Barlow Condensed',sans-serif;text-transform:uppercase;line-height:1}
.s{display:block;font-size:12px;letter-spacing:2.5px;color:#758AA6}.b{display:block;font-size:24px;letter-spacing:3px;color:#1A2F4A;font-weight:600}
h1{margin:0;font-family:'Barlow Condensed',sans-serif;font-weight:500;text-transform:uppercase;letter-spacing:2px;font-size:24px;color:#1A2F4A}
p{margin:6px 0 20px;font-family:'Playfair Display',serif;font-style:italic;color:#333}
label{display:flex;flex-direction:column;gap:6px;font-size:14px;color:#1A2F4A}
input{height:46px;border:1px solid #758AA6;padding:0 12px;font:16px Barlow,sans-serif;border-radius:0}
input:focus-visible,button:focus-visible{outline:2px solid #2382C8;outline-offset:2px}
button{margin-top:16px;width:100%;height:50px;border:0;background:#2382C8;color:#fff;font-family:'Barlow Condensed',sans-serif;text-transform:uppercase;letter-spacing:2px;font-size:18px;cursor:pointer}
.err{margin:12px 0 0;color:#B42318;font-size:14px}
</style></head><body><main>
<div class="logo"><svg width="40" height="40" viewBox="0 0 34 34" aria-hidden="true"><rect x="1" y="1" width="32" height="32" fill="#2382C8"/><path d="M9 26V14l8-6 8 6v12M13 26v-7a4 4 0 0 1 8 0v7M17 4v4" stroke="#fff" stroke-width="1.6" fill="none"/></svg><span class="t"><span class="s">Notre-Dame de</span><span class="b">Fourvière</span></span></div>
<h1>Accès réservé</h1><p>Cette maquette est en cours de revue. Saisissez le mot de passe qui vous a été communiqué.</p>
<form method="post" action="/__login"><input type="hidden" name="next" value="${esc(next)}">
<label for="pw">Mot de passe<input id="pw" name="password" type="password" autocomplete="current-password" required autofocus></label>
${error ? '<div class="err" role="alert">Mot de passe incorrect.</div>' : ''}
<button type="submit">Entrer</button></form></main></body></html>`;
  return new Response(html, {
    status: 401,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': NOINDEX },
  });
}

export async function onRequest({ request, env, next }) {
  if (!env.SITE_PASSWORD || !env.AUTH_SECRET) {
    return new Response('Password gate is not configured (set SITE_PASSWORD and AUTH_SECRET).', { status: 500, headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': NOINDEX } });
  }
  const url = new URL(request.url);

  if (url.pathname === '/logout') {
    return new Response(null, { status: 303, headers: { Location: '/', 'Set-Cookie': `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`, 'Cache-Control': 'no-store', 'X-Robots-Tag': NOINDEX } });
  }

  if (url.pathname === '/__login') {
    if (request.method !== 'POST') return new Response(null, { status: 303, headers: { Location: '/', 'X-Robots-Tag': NOINDEX } });
    let target = '/', given = '';
    try {
      const form = await request.formData();
      target = safeNext(form.get('next'), url.origin);
      given = String(form.get('password') || '');
    } catch {
      return loginPage('/', true); // malformed body: show the form again rather than an error page
    }
    // compare fixed-length digests so the comparison takes the same time whatever the input
    const ok = safeEqual(await hmac(env.AUTH_SECRET, `pw.${given}`), await hmac(env.AUTH_SECRET, `pw.${env.SITE_PASSWORD}`));
    if (!ok) {
      await new Promise((r) => setTimeout(r, 600)); // slow down guessing a little
      return loginPage(target, true);
    }
    return new Response(null, {
      status: 303,
      headers: {
        Location: target,
        'Set-Cookie': `${COOKIE}=${await makeToken(env.AUTH_SECRET)}; Path=/; Max-Age=${MAX_AGE}; HttpOnly; Secure; SameSite=Lax`,
        'Cache-Control': 'no-store',
        'X-Robots-Tag': NOINDEX,
      },
    });
  }

  if (await validToken(readCookie(request, COOKIE), env.AUTH_SECRET)) {
    const res = await next();
    const out = new Response(res.body, res);
    out.headers.set('X-Robots-Tag', NOINDEX);
    // gated content must not sit in shared caches, and pages must not come back from the cache after logout
    const html = (out.headers.get('Content-Type') || '').includes('text/html');
    out.headers.set('Cache-Control', html ? 'private, no-store' : 'private, max-age=0, must-revalidate');
    return out;
  }

  return loginPage(safeNext(url.pathname + url.search, url.origin), false);
}
