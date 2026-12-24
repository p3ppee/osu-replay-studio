// Loads ./.env if there is one. Import this first. Variables already set by the host take priority.
import { fileURLToPath } from 'node:url';

try { process.loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url))); }
catch (e) { if (e.code !== 'ENOENT') console.warn(`.env not loaded: ${e.message}`); }
