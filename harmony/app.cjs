// Passenger / LiteSpeed (CloudLinux Node.js selector) startup file. CommonJS on purpose: the host require()s it.
// Secrets are NOT passed through the selector's environment: they live in PRIVATE_DIR/.env (generated on the server).
const path = require('node:path');
process.env.PRIVATE_DIR ||= path.resolve(__dirname, '..', 'harmony-private');
process.env.HARMONY_ENV_FILE ||= path.join(process.env.PRIVATE_DIR, '.env');
import('./src/server.ts').then((m) => m.startHosted()).catch((e) => { console.error('harmony failed to start:', e && e.message); process.exit(1); });
