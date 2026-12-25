import { createClient } from 'redis';

// The local fallback counts even while Redis is healthy, so losing Redis
// mid-window does not reset this process's budget.
export function limits(url, loginMax = 20, apiMax = 600) {
  const client =
    url &&
    createClient({
      url,
      disableOfflineQueue: true,
      commandsQueueMaxLength: 500,
      commandOptions: { timeout: 100, rejectInFlight: true },
      socket: { connectTimeout: 500, reconnectStrategy: (n) => Math.min(4000, 250 * (n + 1)) },
    });
  if (client) {
    client.on('error', () => {}); // readiness reports fallback mode
    void client.connect().catch(() => console.warn('Using local rate limits.'));
  }
  const counters = new Map();
  let minute;
  return {
    mode: () => (client?.isReady ? 'redis' : 'local'),
    close: () => {
      if (client?.isOpen) client.destroy();
    },
    async check(ip, auth) {
      const now = Math.floor(Date.now() / 1000);
      const window = Math.floor(now / 60);
      if (minute !== window) {
        counters.clear();
        minute = window;
      }
      const limit = auth ? loginMax : apiMax;
      const key = 'fc:edge:' + window + ':' + (auth ? 'auth:' : 'api:') + ip;
      let count = (counters.get(key) ?? 0) + 1;
      if (counters.size < 10000 || counters.has(key)) counters.set(key, count);
      else count = limit + 1;
      if (client?.isReady && count <= limit) {
        try {
          const [shared] = await client.multi().incr(key).expire(key, 65).exec();
          count = Math.max(count, shared);
        } catch {
          /* local counter still applies */
        }
      }
      return { limit, remaining: Math.max(0, limit - count), blocked: count > limit, reset: 60 - (now % 60) };
    },
  };
}
