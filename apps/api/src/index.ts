import { createApiServer } from './app.js';

// performance.now() is relative to Node process startup, including static imports.
const entryMs = Math.round(performance.now());

async function main() {
  const started = performance.now();
  const port = Number(process.env.PORT ?? '4000');
  const host = process.env.HOST ?? '127.0.0.1';

  const server = await createApiServer();
  const configured = performance.now();
  await server.app.listen({ port, host });
  server.app.log.info(
    {
      host, port, dialect: server.ctx.dbHandle.dialect,
      startupMs: Math.round(performance.now() - started),
      processToEntryMs: entryMs,
      serverSetupMs: Math.round(configured - started),
      listenMs: Math.round(performance.now() - configured),
      processToReadyMs: Math.round(performance.now()),
    },
    'ActionBridge API listening'
  );

  const shutdown = async (signal: string) => {
    server.app.log.info({ signal }, 'Shutting down ActionBridge API');
    await server.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  if (process.send) {
    process.send('actionbridge-api-ready', () => { if (process.connected) process.disconnect(); });
  }
}

main().catch((err) => {
  console.error('Fatal API startup error:', err);
  process.exit(1);
});
