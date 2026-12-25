import { createClient } from 'redis';

// The catalog must still start when its optional cache is offline.
export function connectCache(url) {
  if (!url) return null;
  let client;
  try {
    client = createClient({
      url,
      disableOfflineQueue: true,
      commandsQueueMaxLength: 500,
      commandOptions: { timeout: 100, rejectInFlight: true },
      socket: {
        connectTimeout: 500,
        reconnectStrategy: retries => Math.min(250 * 2 ** Math.min(retries, 4), 4000),
      },
    });
  } catch {
    console.warn('Invalid REDIS_URL. Using PostgreSQL only.');
    return null;
  }

  let warned = false;
  client.on('error', () => {
    if (!warned) console.warn('Redis unavailable. Catalog reads will use PostgreSQL.');
    warned = true;
  });
  client.on('ready', () => { warned = false; });
  void client.connect().catch(() => console.warn('Redis connection stopped. Using PostgreSQL.'));
  return client;
}
