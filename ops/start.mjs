import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { createServer } from 'node:net';

const names = ['auth', 'product', 'cart', 'inventory', 'checkout'];
const configs = names.map((name, i) => ({
  dir: name + '-service',
  env: {
    ...parseEnv(readFileSync(name + '-service/.env', 'utf8')),
    PORT: String(5200 + i),
    AUTH_SERVICE_URL: 'http://127.0.0.1:5200',
    PRODUCT_SERVICE_URL: 'http://127.0.0.1:5201',
    CART_SERVICE_URL: 'http://127.0.0.1:5202',
    INVENTORY_SERVICE_URL: 'http://127.0.0.1:5203',
  },
}));
const edge = { dir: 'api-gateway', env: parseEnv(readFileSync('api-gateway/.env', 'utf8')) };
for (const { env } of [...configs, edge]) {
  await new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', () =>
      reject(Error('Port ' + env.PORT + ' already in use. Stop the old launcher first.')),
    );
    probe.listen(Number(env.PORT), '127.0.0.1', () => probe.close(resolve));
  });
}
const children = [];
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
}
function start({ dir, env }, file) {
  const child = spawn(process.execPath, [file], {
    cwd: dir,
    env: { ...process.env, ...env },
    stdio: 'inherit',
  });
  children.push(child);
  child.once('error', () => stop(1));
  child.once('exit', () => {
    if (!stopping) {
      console.error(dir, file, 'exited');
      stop(1);
    }
  });
}
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => stop(0));
for (const config of [...configs, edge]) start(config, 'server.js');
start(configs[4], 'workers/publishOrders.js');
start(configs[2], 'workers/consumeOrders.js');
