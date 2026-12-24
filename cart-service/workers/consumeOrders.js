import { setTimeout as delay } from 'node:timers/promises';
import { prisma } from '../db/prisma.js';
import { cartConsumer, consumeOrders } from './orderEvents.js';

const topic = process.env.KAFKA_ORDER_TOPIC || 'commerce.orders';
const groupId = process.env.KAFKA_CART_GROUP || 'cart-orders-v1';
let stopping = false;
let wake;
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
  stopping = true;
  wake?.();
});

while (!stopping) {
  const consumer = cartConsumer(groupId);
  const stopped = new Promise(resolve => { wake = resolve; });
  consumer.on(consumer.events.CRASH, () => wake());
  try {
    await consumeOrders(consumer, prisma, topic, info => console.log('Cart offset committed', info));
    console.log('Cart consumer ready', topic, groupId);
    await stopped;
  } catch (error) {
    console.error('Cart consumer unavailable', error.code || error.name);
  } finally {
    await consumer.disconnect().catch(() => {});
  }
  if (!stopping) {
    console.error('Retrying from last committed offset in 3s.');
    await delay(3000);
  }
}
await prisma.$disconnect();
