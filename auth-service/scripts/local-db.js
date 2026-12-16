import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const local = `${root}.local`;
const data = `${local}/postgres`;

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed (${result.status}).`);
}

if (process.argv[2] === 'stop') {
  run('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']);
} else {
  mkdirSync(local, { recursive: true, mode: 0o700 });
  if (!existsSync(`${data}/PG_VERSION`)) {
    if (existsSync(`${root}.env`)) {
      throw new Error('Existing .env found. Review it before initializing a new local database.');
    }
    const password = randomBytes(24).toString('hex');
    const passwordFile = `${local}/init-password`;
    writeFileSync(passwordFile, password, { mode: 0o600 });
    try {
      run('initdb', ['-D', data, '-U', 'flash_app', '--auth=scram-sha-256', `--pwfile=${passwordFile}`]);
    } finally {
      unlinkSync(passwordFile);
    }
    writeFileSync(`${root}.env`, `PORT=5000\nDATABASE_URL=postgresql://flash_app:${password}@127.0.0.1:55432/flash_commerce_learning\n`, { mode: 0o600 });
  }
  const running = spawnSync('pg_ctl', ['-D', data, 'status'], { stdio: 'ignore' });
  if (running.status !== 0) {
    run('pg_ctl', ['-D', data, '-l', `${local}/postgres.log`, '-o', "-h 127.0.0.1 -p 55432 -k ''", '-w', 'start']);
  }
  process.loadEnvFile(`${root}.env`);
  const { default: pg } = await import('pg');
  const url = new URL(process.env.DATABASE_URL);
  url.pathname = '/postgres';
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  try {
    const result = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', ['flash_commerce_learning']);
    if (result.rowCount === 0) await client.query('CREATE DATABASE flash_commerce_learning');
    console.log('Local learning database ready on 127.0.0.1:55432.');
  } finally {
    await client.end();
  }
}
