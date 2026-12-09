// Signing in with Steam and talking to the game's server, for the Item maker and Gallery (and the hosted copy of
// IdleModels at models.idlebound.io, where every page needs a sign-in first). The server checks the Steam login and
// hands back a token that only works for the gallery.
export const WEB = !!window.IDLEMODELS_WEB;
const KEY = 'idlemodels_login';
// localStorage 'idlemodels_server' points a development copy at a local server (npm run dev in server/).
export const SERVER = (() => { try { return localStorage.getItem('idlemodels_server') || ''; } catch { return ''; } })() || 'https://idlebound.reallynxlive.workers.dev';

const store = {
  get() { try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; } },
  set(v) { try { v ? localStorage.setItem(KEY, JSON.stringify(v)) : localStorage.removeItem(KEY); } catch {} },
};

// The server sends the player back with #token=…&pid=…&name=…&admin=0|1 (or #error=…) after Steam.
let signInError = '';
(function readReturn() {
  if (!location.hash.includes('token=') && !location.hash.includes('error=')) return;
  const h = new URLSearchParams(location.hash.slice(1));
  if (h.get('token')) store.set({ token: h.get('token'), pid: h.get('pid'), name: h.get('name') || '', admin: h.get('admin') === '1' });
  else signInError = { 'no-character': 'Make a character in IdleBound first, then sign in.', banned: 'This account is banned.' }[h.get('error')] || 'Steam sign-in failed. Try again.';
  history.replaceState(null, '', location.pathname + location.search);
})();

export const login = () => store.get();
export function signIn() { location.href = `${SERVER}/auth/steam/web?to=${encodeURIComponent(location.origin + location.pathname)}`; }
export function signOut() { store.set(null); location.reload(); }

export async function api(path, body, method = body ? 'POST' : 'GET') {
  const me = login();
  const res = await fetch(SERVER + path, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(me ? { Authorization: `Bearer ${me.token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && me) { store.set(null); gate(true); }
  if (!res.ok) throw new Error(data.error || `The server said ${res.status}`);
  return data;
}

// The sign-in screen over the whole page: always on the hosted copy until signed in, and on the local copy when a
// gallery call needs it (force).
export function gate(force = false) {
  if (login() || (!WEB && !force)) return !!login();
  let el = document.getElementById('gate');
  if (!el) {
    el = document.createElement('div');
    el.id = 'gate';
    el.innerHTML = `<div class="gateBox"><img class="gateLogo" src="/Assets/UI/logo-transparent.png" alt="IdleBound"><h1>IdleModels</h1><p>Make items for IdleBound and share them in the gallery.</p>
      <button class="primary steam" id="gateSignIn">Sign in through Steam</button><p class="bad" id="gateError"></p>
      <p class="muted">You need an IdleBound character.</p></div>`;
    document.body.appendChild(el);
    el.querySelector('#gateSignIn').addEventListener('click', signIn);
  }
  el.querySelector('#gateError').textContent = signInError;
  el.hidden = false;
  return false;
}

// The links every page shares: the modeller, the Item maker, the Gallery, and who is signed in.
export function navHtml(here) {
  const me = login();
  const link = (href, name) => `<a class="btn${here === href ? ' on' : ''}" href="${href}">${name}</a>`;
  return `${link('/', 'Modeller')}${link('/items.html', 'Item maker')}${link('/gallery.html', 'Gallery')}`
    + (me ? `<span class="who muted" title="Signed in through Steam">${esc(me.name)}</span><button id="signOut">Sign out</button>` : WEB ? '' : '<button id="signInBtn">Sign in</button>');
}
export function wireNav(root = document) {
  root.querySelector('#signOut')?.addEventListener('click', signOut);
  root.querySelector('#signInBtn')?.addEventListener('click', signIn);
}
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

if (WEB) document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', () => gate()) : gate();
