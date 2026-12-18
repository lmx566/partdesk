import fs from 'node:fs';
import path from 'node:path';
import { buildApp } from './app.js';

const PORT = Number(process.env.PORT || (process.env.NODE_ENV === 'production' ? 3000 : 3001));
const HTTPS_PORT = Number(process.env.HTTPS_PORT || 3443);
const HOST = process.env.HOST || '0.0.0.0';

async function main() {
  const { app, ctx } = await buildApp({ logger: true });
  await app.listen({ port: PORT, host: HOST });
  console.log(`PartDesk HTTP server running at http://${HOST}:${PORT}`);

  const certPath = process.env.SSL_CERT_PATH || path.join(ctx.dataDir, 'certs', 'server.crt');
  const keyPath = process.env.SSL_KEY_PATH || path.join(ctx.dataDir, 'certs', 'server.key');

  if (HTTPS_PORT > 0 && fs.existsSync(certPath) && fs.existsSync(keyPath)) {
    const { app: httpsApp } = await buildApp({
      logger: true,
      dbCtx: ctx,
      https: {
        cert: fs.readFileSync(certPath),
        key: fs.readFileSync(keyPath),
      },
    });
    await httpsApp.listen({ port: HTTPS_PORT, host: HOST });
    console.log(`PartDesk HTTPS server running at https://${HOST}:${HTTPS_PORT}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
