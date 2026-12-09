// Steam sends the website's sign-ins here (so its sign-in page names models.idlebound.io); the server checks the answer.
import { SERVER } from './server-url.js';
location.replace(`${SERVER}/auth/steam/web/return${location.search}`);
