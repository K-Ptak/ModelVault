// Sprawdzenie stanu dla Dockera (HEALTHCHECK): działa też z własnym certyfikatem TLS.
'use strict';
const tls = !!((process.env.TLS_CERT || process.env.MV_TLS_CERT) && (process.env.TLS_KEY || process.env.MV_TLS_KEY));
const port = Number(process.env.PORT || process.env.MV_PORT || 8080);
const mod = require(tls ? 'https' : 'http');
const req = mod.get({ host: '127.0.0.1', port, path: '/healthz', rejectUnauthorized: false, timeout: 4000 }, (res) => process.exit(res.statusCode === 200 ? 0 : 1));
req.on('error', () => process.exit(1));
req.on('timeout', () => { req.destroy(); process.exit(1); });
