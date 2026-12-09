// The shared links at the top of the modeller (account.js).
import { navHtml, wireNav } from './account.js';
const nav = document.getElementById('siteNav');
if (nav) { nav.innerHTML = navHtml(location.pathname === '/index.html' ? '/' : location.pathname); wireNav(nav); }
