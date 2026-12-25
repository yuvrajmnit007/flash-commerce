import { gateway } from './app.js';

const app = gateway();
const port = Number(process.env.PORT || 8080);
const server = app.listen(port, process.env.BIND_HOST || '127.0.0.1', () => {
  console.log('Flash Commerce gateway ready on port', port);
});
for (const sig of ['SIGINT', 'SIGTERM'])
  process.once(sig, () => {
    server.close(app.locals.close);
  });
