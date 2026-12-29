/**
 * The pages a `snoutdata login` shows in the browser, served by the CLI's own loopback server.
 *
 * They wear the dashboard's sign-in gate (its
 * `.gate-card`, `.btn-provider` and `.sso-*` rules in `styles.css`): the same tokens, the same card,
 * the same ways in, so signing in from a terminal looks like signing in to the product rather
 * than a page a tool printed. The tokens are copied, not imported, because this is one bundled file
 * with nothing to load; keep them in step with the dashboard's `:root` by hand.
 *
 * Everything is inline: no stylesheet, no font, no script. The only thing fetched is the logo from
 * snoutdata.com, and a page that cannot reach it keeps its layout (the image has a fixed box). The
 * done page renders after the loopback server has closed, which is the other reason nothing here is
 * served by it.
 *
 * Every value that came from outside (an email typed in, an error from a provider) goes through
 * `escapeHtml`. The forms post back to the loopback with the run's own token, so a page elsewhere on
 * the machine cannot drive this sign-in.
 */

export function escapeHtml(text: string): string {
	return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

const LOGO = 'https://snoutdata.com/logo-mark.png';

// The dashboard's tokens, light and dark from the system.
const STYLE = `
:root {
	color-scheme: light dark;
	--bg-app: light-dark(#f7f7f4, #0a0c10);
	--bg-card: light-dark(#ffffff, #12161f);
	--bg-input: light-dark(#ffffff, #151a24);
	--bg-hover: light-dark(#f0efe9, #1b212e);
	--border: light-dark(#e5e3da, #232a38);
	--border-soft: light-dark(#edece5, #1a212c);
	--fg: light-dark(#26251e, #f1f4f9);
	--fg-dim: light-dark(#76756d, #8a94a8);
	--btn-bg: light-dark(#26251e, #f1f4f9);
	--btn-fg: light-dark(#f7f7f4, #0a0c10);
	--btn-bg-hover: light-dark(#38362d, #ffffff);
	--btn-secondary: light-dark(#ecebe4, #1b212e);
	--btn-secondary-hover: light-dark(#e3e1d8, #232a38);
	--live: light-dark(#2f9a78, #4fc29c);
	--error: light-dark(#c0392b, #f48771);
	--ring: color-mix(in srgb, var(--fg) 45%, transparent);
	--radius: 12px;
	--radius-xl: 22px;
	--shadow-pop: 0 6px 22px light-dark(rgba(20, 18, 12, 0.1), rgba(0, 0, 0, 0.55)), 0 1px 3px light-dark(rgba(20, 18, 12, 0.06), rgba(0, 0, 0, 0.4));
	--ease: cubic-bezier(0.2, 0, 0, 1);
	--dur: 140ms;
	--font-ui: -apple-system, BlinkMacSystemFont, system-ui, 'Segoe UI', Ubuntu, sans-serif;
	--font-mono: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
* { box-sizing: border-box; }
body {
	margin: 0;
	background: var(--bg-app);
	color: var(--fg);
	font-family: var(--font-ui);
	font-size: 15px;
	line-height: 1.55;
}
.gate { display: grid; place-items: center; min-height: 100vh; padding: 20px; }
.gate-card {
	width: min(400px, 100%);
	display: flex;
	flex-direction: column;
	gap: 14px;
	background: var(--bg-card);
	border: 1px solid var(--border);
	border-radius: var(--radius-xl);
	box-shadow: var(--shadow-pop);
	padding: 28px;
	text-align: center;
	animation: rise 320ms var(--ease) both;
}
.brand-mark { display: block; width: 40px; height: 40px; margin: 0 auto; }
h1 { margin: 0; font-size: 28px; font-weight: 700; letter-spacing: -0.02em; }
p { margin: 0; }
.muted { color: var(--fg-dim); }
.small { font-size: 13px; }
.stack { display: flex; flex-direction: column; gap: 10px; }
button, a.btn {
	font: inherit;
	font-size: 14px;
	font-weight: 500;
	color: var(--fg);
	background: var(--btn-secondary);
	border: 1px solid var(--border-soft);
	border-radius: var(--radius);
	padding: 9px 12px;
	cursor: pointer;
	text-decoration: none;
	transition: background var(--dur) var(--ease), border-color var(--dur) var(--ease), transform var(--dur) var(--ease);
}
button:where(:hover), a.btn:where(:hover) { background: var(--btn-secondary-hover); }
button:active, a.btn:active { transform: scale(0.97); }
button:focus-visible, a:focus-visible, input:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
.btn-provider { display: flex; align-items: center; justify-content: center; gap: 10px; width: 100%; }
.btn-primary { background: var(--btn-bg); border-color: transparent; color: var(--btn-fg); width: 100%; }
.btn-primary:hover { background: var(--btn-bg-hover); }
.or { display: flex; align-items: center; gap: 10px; color: var(--fg-dim); font-size: 12px; }
.or::before, .or::after { content: ''; flex: 1; height: 1px; background: var(--border); }
form { display: flex; flex-direction: column; gap: 9px; text-align: left; margin: 0; }
label { font-size: 13px; font-weight: 500; }
input {
	font-family: var(--font-ui);
	font-size: 14px;
	line-height: 1.5;
	color: var(--fg);
	background: var(--bg-input);
	border: 1px solid var(--border);
	border-radius: var(--radius);
	padding: 10px 12px;
	width: 100%;
}
input.code { font-family: var(--font-mono); font-size: 20px; letter-spacing: 0.3em; text-align: center; }
.error { font-size: 13px; color: var(--error); text-align: left; }
.link { align-self: flex-start; padding: 0; border: 0; background: none; font-size: 13px; color: var(--fg-dim); text-decoration: underline; }
.link:hover { background: none; color: var(--fg); }
.where { border-top: 1px solid var(--border); padding-top: 14px; }
code, .terminal { font-family: var(--font-mono); font-size: 13px; }
.terminal {
	display: block;
	text-align: left;
	background: var(--bg-app);
	border: 1px solid var(--border);
	border-radius: var(--radius);
	padding: 12px 14px;
	color: var(--fg);
	font-size: 12.5px;
	overflow-wrap: anywhere;
}
.gate-card.wide { width: min(440px, 100%); }
.terminal .prompt { color: var(--fg-dim); user-select: none; }
.terminal .ok { color: var(--live); }
.badge {
	width: 56px;
	height: 56px;
	margin: 2px auto 0;
	border-radius: 50%;
	display: grid;
	place-items: center;
	background: color-mix(in srgb, var(--badge) 14%, transparent);
	color: var(--badge);
	animation: pop 420ms var(--ease) both 80ms;
}
.badge svg path { stroke-dasharray: 30; stroke-dashoffset: 30; animation: draw 360ms var(--ease) forwards 300ms; }
@keyframes rise { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
@keyframes pop { from { transform: scale(0.6); opacity: 0; } to { transform: none; opacity: 1; } }
@keyframes draw { to { stroke-dashoffset: 0; } }
@media (prefers-reduced-motion: reduce) {
	.gate-card, .badge { animation: none; }
	.badge svg path { animation: none; stroke-dashoffset: 0; }
	button, a.btn { transition: none; }
}
`;

function shell(inner: string, wide = false): string {
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>SnoutData</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<style>${STYLE}</style></head>
<body><main class="gate"><div class="gate-card${wide ? ' wide' : ''}">
<img class="brand-mark" src="${LOGO}" width="40" height="40" alt="">
${inner}
</div></main></body></html>`;
}

/** What the card says it is for, under every form: a terminal on this machine is waiting. */
function footnote(profile?: string): string {
	const who = profile ? ` as profile <strong>${escapeHtml(profile)}</strong>` : '';
	return `<p class="small muted where">Signing in the <code>snoutdata</code> CLI on this computer${who}. Your terminal carries on once you are in.</p>`;
}

function errorLine(error?: string): string {
	return error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : '';
}

/** Is Continue with ChatGPT offered? Off until the sign-in service answers for it. */
export const CHATGPT_SIGN_IN: boolean = false;

/** The ways in, as the dashboard offers them. */
export function chooserPage(options: {
	token: string;
	email?: string;
	error?: string;
	profile?: string;
	google: boolean;
	chatGpt?: boolean;
}): string {
	const t = encodeURIComponent(options.token);
	const chatGpt = (options.chatGpt ?? CHATGPT_SIGN_IN)
		? `\n<a class="btn btn-provider" data-oai-siwc-button href="/chatgpt?t=${t}">${CHATGPT_ICON}Continue with ChatGPT</a>`
		: '';
	const google = options.google
		? `<a class="btn btn-provider" href="/google?t=${t}">${GOOGLE_ICON}Continue with Google</a>`
		: '';
	return shell(`<h1>SnoutData</h1>
<p class="small muted">Sign in with the same account as the app and the dashboard.</p>
<div class="stack">
${google}
<a class="btn btn-provider" href="/github?t=${t}">${GITHUB_ICON}Continue with GitHub</a>${chatGpt}
<div class="or">or</div>
<form method="post" action="/email">
<input type="hidden" name="t" value="${escapeHtml(options.token)}">
<label for="email">Work email</label>
<input id="email" name="email" type="email" autocomplete="email" placeholder="you@company.com" required value="${escapeHtml(options.email ?? '')}"${options.email ? '' : ' autofocus'}>
${errorLine(options.error)}
<button class="btn-primary" type="submit">Continue</button>
</form>
<p class="small muted">Your company's identity provider if it has one, or a code sent to that address.</p>
</div>
${footnote(options.profile)}`);
}

/** The email-code step: six digits, the address they went to, and a quiet way to send another. */
export function codePage(options: { token: string; email: string; error?: string; notice?: string; profile?: string }): string {
	const t = escapeHtml(options.token);
	return shell(`<h1>Check your email</h1>
<p class="small muted">We sent a code to <strong>${escapeHtml(options.email)}</strong>.</p>
<form method="post" action="/code">
<input type="hidden" name="t" value="${t}">
<label for="code">Code</label>
<input id="code" class="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,8}" maxlength="8" required autofocus>
${errorLine(options.error)}
${options.notice ? `<p class="small muted" role="status">${escapeHtml(options.notice)}</p>` : ''}
<button class="btn-primary" type="submit">Sign in</button>
</form>
<form method="post" action="/resend">
<input type="hidden" name="t" value="${t}">
<button class="link" type="submit">Send another code</button>
</form>
<form method="get" action="/">
<input type="hidden" name="t" value="${t}">
<button class="link" type="submit">Use another way to sign in</button>
</form>
${footnote(options.profile)}`);
}

const CHECK = `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const CROSS = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>`;

/** Signed in: who, and what to type next. The terminal has already moved on by the time this shows. */
export function donePage(options: { email?: string; profile?: string } = {}): string {
	const as = options.email ? `<p class="muted">as <strong style="color:var(--fg)">${escapeHtml(options.email)}</strong></p>` : '';
	const flag = options.profile ? ` --profile ${escapeHtml(options.profile)}` : '';
	return shell(`<div class="badge" style="--badge:var(--live)">${CHECK}</div>
<h1>Signed in</h1>
${as}
<p class="small muted where">Your terminal is signed in. Next, try:</p>
<span class="terminal"><span class="prompt">$ </span>snoutdata projects list${flag}</span>
<p class="small muted">You can close this tab.</p>`, true);
}

/** Refused, with what was said and what to do, since the terminal is left waiting for nothing. */
export function failedPage(detail?: string): string {
	return shell(`<div class="badge" style="--badge:var(--error)">${CROSS}</div>
<h1>Sign-in failed</h1>
<p class="muted">${escapeHtml(detail ?? 'Something went wrong.')}</p>
<span class="terminal"><span class="prompt">$ </span>snoutdata login</span>
<p class="small muted">Run that in your terminal to try again.</p>`);
}

const GOOGLE_ICON = `<svg width="17" height="17" viewBox="0 0 18 18" aria-hidden="true"><path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62Z"/><path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18Z"/><path fill="#FBBC05" d="M3.97 10.72a5.4 5.4 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3.01-2.33Z"/><path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58C13.46.9 11.43 0 9 0A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58Z"/></svg>`;
const GITHUB_ICON = `<svg width="17" height="17" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.4 7.4 0 0 1 2-.27c.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z"/></svg>`;
// OpenAI's own ChatGPT logo, as its button guidelines require.
const CHATGPT_ICON = `<svg width="17" height="17" viewBox="0 0 21 21" fill="currentColor" aria-hidden="true"><path d="M11.8102 19.1625C11.2327 19.1625 10.6841 19.0528 10.1643 18.8334C9.64459 18.6139 9.18259 18.3078 8.77834 17.9151C8.33944 18.0653 7.88322 18.1404 7.40967 18.1404C6.63582 18.1404 5.91972 17.9498 5.26137 17.5686C4.60302 17.1875 4.07172 16.6677 3.66747 16.0094C3.27477 15.351 3.07842 14.6176 3.07842 13.8091C3.07842 13.4742 3.12462 13.1103 3.21702 12.7176C2.75502 12.2903 2.39697 11.7994 2.14287 11.245C1.88877 10.679 1.76172 10.09 1.76172 9.47785C1.76172 8.85415 1.89454 8.25355 2.16019 7.67605C2.42584 7.09855 2.79544 6.6019 3.26899 6.1861C3.75409 5.75875 4.31427 5.46422 4.94952 5.30252C5.07657 4.64417 5.34222 4.05512 5.74647 3.53537C6.16227 3.00407 6.67047 2.58827 7.27107 2.28797C7.87167 1.98767 8.51269 1.83752 9.19414 1.83752C9.77164 1.83752 10.3203 1.94725 10.84 2.1667C11.3598 2.38615 11.8218 2.69222 12.226 3.08492C12.6649 2.93477 13.1211 2.8597 13.5947 2.8597C14.3685 2.8597 15.0846 3.05027 15.743 3.43142C16.4013 3.81257 16.9269 4.33232 17.3196 4.99067C17.7238 5.64902 17.9259 6.38245 17.9259 7.19095C17.9259 7.5259 17.8797 7.88973 17.7873 8.28242C18.2493 8.70977 18.6074 9.20643 18.8615 9.77238C19.1156 10.3268 19.2426 10.91 19.2426 11.5222C19.2426 12.1459 19.1098 12.7465 18.8442 13.324C18.5785 13.9015 18.2031 14.4039 17.718 14.8313C17.2445 15.2471 16.6901 15.5358 16.0548 15.6975C15.9278 16.3559 15.6564 16.9449 15.2406 17.4647C14.8363 17.996 14.3339 18.4118 13.7333 18.7121C13.1327 19.0124 12.4917 19.1625 11.8102 19.1625ZM7.53094 16.9969C8.10844 16.9969 8.61087 16.8756 9.03822 16.6331L12.2953 14.762C12.4108 14.6811 12.4686 14.5714 12.4686 14.4328V12.9429L8.27592 15.351C8.02182 15.5012 7.76772 15.5012 7.51362 15.351L4.23919 13.4626C4.23919 13.4973 4.23342 13.5377 4.22187 13.5839C4.22187 13.6301 4.22187 13.6994 4.22187 13.7918C4.22187 14.3808 4.36047 14.9237 4.63767 15.4203C4.92642 15.9054 5.32489 16.2866 5.83309 16.5638C6.34129 16.8525 6.90724 16.9969 7.53094 16.9969ZM7.70419 14.1729C7.77349 14.2076 7.83702 14.2249 7.89477 14.2249C7.95252 14.2249 8.01027 14.2076 8.06802 14.1729L9.36739 13.4279L5.19207 11.0024C4.93797 10.8523 4.81092 10.6271 4.81092 10.3268V6.56725C4.23342 6.82135 3.77142 7.21405 3.42492 7.74535C3.07842 8.2651 2.90517 8.8426 2.90517 9.47785C2.90517 10.0438 3.04954 10.5866 3.33829 11.1064C3.62704 11.6261 4.00242 12.0189 4.46442 12.2845L7.70419 14.1729ZM11.8102 18.0191C12.4224 18.0191 12.9768 17.8805 13.4734 17.6033C13.9701 17.3261 14.3628 16.9449 14.6515 16.4598C14.9403 15.9747 15.0846 15.4319 15.0846 14.8313V11.0891C15.0846 10.9505 15.0269 10.8465 14.9114 10.7772L13.5947 10.0149V14.8486C13.5947 15.1489 13.4676 15.3741 13.2135 15.5243L9.93912 17.4127C10.5051 17.817 11.1288 18.0191 11.8102 18.0191ZM12.4686 11.6781V9.32192L10.5108 8.21312L8.53579 9.32192V11.6781L10.5108 12.7869L12.4686 11.6781ZM7.40967 6.15145C7.40967 5.85115 7.53672 5.62592 7.79082 5.47577L11.0652 3.58735C10.4993 3.1831 9.87559 2.98097 9.19414 2.98097C8.58199 2.98097 8.02759 3.11957 7.53094 3.39677C7.03429 3.67397 6.64159 4.05512 6.35284 4.54022C6.07564 5.02532 5.93704 5.56817 5.93704 6.16878V9.89365C5.93704 10.0323 5.99479 10.142 6.11029 10.2228L7.40967 10.9851V6.15145ZM16.2108 14.4328C16.7883 14.1787 17.2445 13.786 17.5794 13.2547C17.9259 12.7234 18.0992 12.1459 18.0992 11.5222C18.0992 10.9562 17.9548 10.4134 17.6661 9.89365C17.3773 9.3739 17.0019 8.9812 16.5399 8.71555L13.3002 6.84445C13.2309 6.79825 13.1673 6.78092 13.1096 6.79248C13.0518 6.79248 12.9941 6.8098 12.9363 6.84445L11.637 7.5721L15.8296 10.0149C15.9567 10.0842 16.0491 10.1766 16.1068 10.2921C16.1761 10.3961 16.2108 10.5231 16.2108 10.6733V14.4328ZM12.7284 5.6317C12.9825 5.47 13.2366 5.47 13.4907 5.6317L16.7825 7.55477C16.7825 7.47393 16.7825 7.36997 16.7825 7.24292C16.7825 6.68852 16.6439 6.163 16.3667 5.66635C16.101 5.15815 15.7141 4.7539 15.2059 4.4536C14.7093 4.1533 14.1318 4.00315 13.4734 4.00315C12.8959 4.00315 12.3935 4.12442 11.9661 4.36697L8.70904 6.23808C8.59354 6.31892 8.53579 6.42865 8.53579 6.56725V8.0572L12.7284 5.6317Z"/></svg>`;
