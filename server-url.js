// The game's server. localStorage 'idlemodels_server' points a development copy at a local one (npm run dev in server/).
export const SERVER = (() => { try { return localStorage.getItem('idlemodels_server') || ''; } catch { return ''; } })() || 'https://idlebound.reallynxlive.workers.dev';
