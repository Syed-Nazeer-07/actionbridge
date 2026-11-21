import { createApiServer } from './app.js';

async function main() {
  const port = Number(process.env.PORT ?? '4000');
  const host = process.env.HOST ?? '127.0.0.1';

  const server = await createApiServer();
  await server.app.listen({ port, host });
  server.app.log.info(
    { host, port, dialect: server.ctx.dbHandle.dialect },
    'ActionBridge API listening'
  );

  const shutdown = async (signal: string) => {
    server.app.log.info({ signal }, 'Shutting down ActionBridge API');
    await server.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Fatal API startup error:', err);
  process.exit(1);
});
