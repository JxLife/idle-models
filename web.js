// The hosted copy of IdleModels (models.idlebound.io) has no modeller server behind it. This answers the editor's
// /api/ calls in the browser instead: a player's models are kept in this browser (IndexedDB), and the families,
// bodies, example models and game icons are files the site build wrote (tools/art/modeler/build-site.cjs).
// Loaded as a plain script before the page's modules, only on the hosted copy.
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

  async function answer(url, init = {}) {
    const method = (init.method || 'GET').toUpperCase(), path = url.pathname;
    if (path === '/api/models' && method === 'GET') {
      const mine = await tx('readonly', s => s.getAll());
      const examples = await realFetch('/data/examples.json').then(r => r.json()).catch(() => []);
      const ids = new Set(mine.map(m => m.id));
      return json([...mine.map(m => ({ id: m.id, name: m.name || m.id })), ...examples.filter(e => !ids.has(e.id)).map(e => ({ id: e.id, name: `${e.name} (example)` }))]);
    }
    const save = path.match(/^\/api\/models\/([^/]+)$/);
    if (save && method === 'POST') {
      if (!ID.test(save[1])) return json({ error: 'Model ids are lower-case letters, digits and _.' }, 400);
      const model = JSON.parse(init.body || '{}');
      try { await tx('readwrite', s => s.put({ ...model, id: save[1] }, save[1])); }
      catch (e) { return json({ error: `Could not save in this browser: ${e.message}` }, 500); }
      return json({ ok: true, note: 'Saved in this browser' });
    }
    const one = path.match(/^\/models\/([a-z0-9_]+)\.json$/);
    if (one && method === 'GET') {
      const m = await tx('readonly', s => s.get(one[1]));
      if (m) { const { id, ...model } = m; return json(model); }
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
  window.IDLEMODELS_DELETE = id => tx('readwrite', s => s.delete(id));
})();
