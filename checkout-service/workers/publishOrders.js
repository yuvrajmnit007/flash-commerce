import { setTimeout as delay } from 'node:timers/promises';
import { prisma } from '../db/prisma.js';
import { orderTopic } from '../services/outbox.js';
import { checkoutKafka, orderProducer, publishPending } from '../services/publisher.js';

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { stopping = true; });

while (!stopping) {
  const kafka = checkoutKafka();
  const producer = orderProducer(kafka);
  try {
    // Provision the development topic explicitly. Production topics are managed separately.
    if (process.env.NODE_ENV !== 'production') {
      const admin = kafka.admin();
      try {
        await admin.connect();
        if (!(await admin.listTopics()).includes(orderTopic)) {
          await admin.createTopics({ topics: [{ topic: orderTopic, numPartitions: 3, replicationFactor: 1 }] });
        }
      } finally { await admin.disconnect(); }
    }
    await producer.connect();
    console.log('Checkout publisher ready', orderTopic);
    while (!stopping) {
      const sent = await publishPending(prisma, producer, orderTopic);
      if (sent) console.log('Order events acknowledged', sent);
      if (sent < 50) await delay(1000);
    }
  } catch (error) {
    console.error('Outbox delivery deferred. Retrying in 3s.', error.code || error.name);
    if (!stopping) await delay(3000);
  } finally {
    await producer.disconnect().catch(() => {});
  }
}
await prisma.$disconnect();
