# Fourvière · Adoptez une pierre

Demo of a donation page for the restoration of the four towers of the Basilica of Notre-Dame de Fourvière (Lyon).
Donors pick a gift — a stone, a cornice stone, a full row (*assise*) or a spire (*flèche*) — and a 3D view of the
basilica turns to it and lights it with a ray of light.

**Status: prototype for review.** All figures, prices and donors are demo data, and the donate button does nothing yet.

## Stack

- [Vite](https://vitejs.dev) + plain HTML/CSS/JS, one responsive page (phone and desktop)
- [three.js](https://threejs.org) for the 3D view, a procedural low-poly model built in code (no external 3D assets, no licence to clear)
- Cloudflare Pages for hosting, with a Pages Function that puts the whole site behind a shared password

```
index.html               page markup (French)
src/main.js              page state: towers, gift options, form, FAQ accordion
src/basilica.js          the 3D view (model, stone grid, selection effects, camera)
src/style.css            styles, fourviere.org look; phone layout under 900px
functions/_middleware.js password gate for every request
public/                  static files copied as is (favicon)
```

## Notes

- 3D controls: drag to rotate. On touch screens, horizontal drags rotate, vertical swipes scroll the page and two fingers zoom. With a mouse, the wheel zooms only with Ctrl/⌘ held or after clicking the view, so it doesn't capture page scrolling.
- If WebGL is unavailable, the page shows a short message instead of the 3D view and everything else keeps working.
- The 3D render loop pauses while the view is off screen or the tab is hidden, and only runs while something moves (camera, selection effects). Quality (pixel ratio, shadows, particles, trees) is picked per device at start and may step down if frames are slow; add `?q=low|medium|high` to the URL to force a tier (disables the automatic step-down).

## Run locally

```bash
npm install
npm run dev            # http://localhost:5173, no password gate
```

To try the password gate locally, copy `.dev.vars.example` to `.dev.vars`, then:

```bash
npm run pages:dev      # builds, then serves dist/ + functions/ on http://localhost:8788 (uses npx wrangler@3)
```

## Deploy on Cloudflare Pages

1. Cloudflare dashboard → Workers & Pages → Create → Pages → connect this repository.
2. Build settings: framework preset **None**, build command `npm run build`, output directory `dist`.
3. Settings → Variables and Secrets, for both Production and Preview, add two **encrypted** variables:
   - `SITE_PASSWORD`: the shared password for reviewers
   - `AUTH_SECRET`: a long random string, for example from `openssl rand -base64 48`
4. Redeploy. The `functions/` folder is picked up automatically.
5. **Important, on the Workers free plan:** go to Settings → Runtime → **Fail open / closed** and choose **Fail closed**.
   By default, once the daily Functions quota (100,000 requests, shared with Workers) runs out, Pages serves the static files
   without running the Function, which bypasses the password gate. Every 401 counts against that quota.

### How the password gate works

`functions/_middleware.js` runs before every request, pages and assets alike:

- A request with a valid cookie goes through to the site. The cookie (`__Host-fv_auth`) is an expiry date signed with HMAC-SHA256 using `AUTH_SECRET`, valid for 30 days, `HttpOnly; Secure; SameSite=Lax`. Gated pages are served with `Cache-Control: private, no-store`.
- Any other request gets a small login page with a 401 status.
- `POST /__login` checks the password and sets the cookie. The redirect target is resolved with the URL parser and must stay on this site. A malformed request just shows the form again.
- `/logout` clears the cookie. Changing `AUTH_SECRET` logs everyone out.
- If either variable is missing, the site refuses every request, so it never ends up public by accident.
- Every response carries `X-Robots-Tag: noindex, nofollow`.

There is no limit on the number of password attempts beyond a short delay after each wrong one. That is fine for a demo with a strong password. For anything longer-lived, use Cloudflare Access instead.

## Roadmap

Next, after the project manager's review:
- connect payment through the Fondation's donation platform, which issues the tax receipts
- a thank-you step with a donor certificate (modal or secondary view, depending on the client's site)
- real campaign figures, prices and gift tiers from the Fondation; tax wording checked by their advisor

Later:
- self-host the web fonts (no call to Google before login, better for GDPR)
- a shareable page for each adopted stone (`/pierre/justice-c21`) and a donor map on the 3D model
- "offer a stone" as a gift with a printable certificate
- scenery: a faint view of Lyon and the Saône below the hill
- an English version
- a live donor wall and campaign progress fed by real donations
