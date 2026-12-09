// The hosted copy of IdleModels (models.idlebound.io) has no modeller server behind it. This answers the editor's
// /api/ calls in the browser instead: a player's models are kept in this browser (IndexedDB) and on their account
// (the game's server, /models/mine), and the families, bodies, example models and game icons are files the site build
// wrote (tools/art/modeler/build-site.cjs). Loaded as a plain script before the page's modules, only on the hosted copy.
(() => {
  window.IDLEMODELS_WEB = true;
  document.documentElement.classList.add('web');
  const realFetch = window.fetch.bind(window);
  let dbp = null;
  const db = () => dbp ||= new Promise((resolve, reject) => {
    const req = indexedDB.open('idlemodels', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('models');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const tx = async (mode, fn) => {
    const store = (await db()).transaction('models', mode).objectStore('models');
    return new Promise((resolve, reject) => { const r = fn(store); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
  };
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const ID = /^[a-z0-9_]{1,48}$/;

  // The account copy. Same server as server-url.js; the sign-in account.js keeps. A model saved here while signed out,
  // or newer here than on the account, goes up the next time the list is read.
  const SERVER = (() => { try { return localStorage.getItem('idlemodels_server') || ''; } catch { return ''; } })() || 'https://idlebound.reallynxlive.workers.dev';
  const token = () => { try { return JSON.parse(localStorage.getItem('idlemodels_login') || 'null')?.token || ''; } catch { return ''; } };
  const cloud = async (path, body) => {
    const t = token();
    if (!t) throw new Error('signed out');
    const res = await realFetch(SERVER + path, { method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${t}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) });
    if (!res.ok) throw Object.assign(new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`), { status: res.status });
    return res;
  };
  let cloudIndex = null;  // { id: t } from the last /models/mine, or null when it couldn't be read
  const readCloud = async () => {
    try { cloudIndex = Object.fromEntries((await (await cloud('/models/mine')).json()).models.map(m => [m.id, m.t])); }
    catch { cloudIndex = null; }
    return cloudIndex;
  };
  const strip = m => { const { id, _t, ...model } = m; return model; };
  const upload = async m => {
    try { const r = await (await cloud(`/models/mine/${m.id}`, JSON.stringify(strip(m)))).json(); if (cloudIndex) cloudIndex[m.id] = r.t; return ''; }
    catch (e) { return e.status === 413 ? 'too big for your account (reference pictures make it bigger)' : e.message === 'signed out' ? 'not signed in' : e.message; }
  };
  const fromCloud = async id => {
    const model = await (await cloud(`/models/mine/${id}`)).json();
    const rec = { ...model, id, _t: cloudIndex?.[id] || Date.now() };
    await tx('readwrite', s => s.put(rec, id)).catch(() => {});
    return rec;
  };

  async function answer(url, init = {}) {
    const method = (init.method || 'GET').toUpperCase(), path = url.pathname;
    if (path === '/api/models' && method === 'GET') {
      const [mine, examples, index] = await Promise.all([tx('readonly', s => s.getAll()), realFetch('/data/examples.json').then(r => r.json()).catch(() => []), readCloud()]);
      if (index) for (const m of mine) if (!(m.id in index) || (m._t || 0) > index[m.id]) upload(m);
      const ids = new Set(mine.map(m => m.id));
      const onlyCloud = index ? await Promise.all(Object.keys(index).filter(id => !ids.has(id)).map(id => fromCloud(id).catch(() => null))) : [];
      const all = [...mine, ...onlyCloud.filter(Boolean)];
      const have = new Set(all.map(m => m.id));
      return json([...all.map(m => ({ id: m.id, name: m.name || m.id })), ...examples.filter(e => !have.has(e.id)).map(e => ({ id: e.id, name: `${e.name} (example)` }))]);
    }
    const save = path.match(/^\/api\/models\/([^/]+)$/);
    if (save && method === 'POST') {
      if (!ID.test(save[1])) return json({ error: 'Model ids are lower-case letters, digits and _.' }, 400);
      const rec = { ...JSON.parse(init.body || '{}'), id: save[1], _t: Date.now() };
      try { await tx('readwrite', s => s.put(rec, save[1])); }
      catch (e) { return json({ error: `Could not save in this browser: ${e.message}` }, 500); }
      const problem = await upload(rec);
      return json({ ok: true, note: problem ? `Saved in this browser only: ${problem}` : 'Saved to your account' });
    }
    const one = path.match(/^\/models\/([a-z0-9_]+)\.json$/);
    if (one && method === 'GET') {
      let m = await tx('readonly', s => s.get(one[1]));
      if ((!m || (cloudIndex?.[one[1]] || 0) > (m._t || 0)) && (cloudIndex ? one[1] in cloudIndex : token())) m = await fromCloud(one[1]).catch(() => m);
      if (m) return json(strip(m));
      return realFetch(`/data/examples/${one[1]}.json`);
    }
    if ((path === '/api/families' || path === '/api/bodies' || path === '/api/item-icons' || path === '/api/item-art') && method === 'GET') return realFetch(`/data${path.slice(4)}.json`);
    if (path === '/api/images' && method === 'POST') return json({ ok: true, path: JSON.parse(init.body || '{}').png });
    if (path === '/api/ai3d' && method === 'GET') return json({ models: [] });
    if (path.startsWith('/api/')) return json({ error: 'Not on the website' }, 404);
    return null;
  }

  window.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href);
    if (url.origin === location.origin) {
      const res = await answer(url, init);
      if (res) return res;
    }
    return realFetch(input, init);
  };
  // Deleting one of your models (the modeller's list), for the hosted copy only.
  window.IDLEMODELS_DELETE = async id => {
    await tx('readwrite', s => s.delete(id));
    await cloud(`/models/mine/${id}/delete`, {}).catch(() => {});
    if (cloudIndex) delete cloudIndex[id];
  };
})();
