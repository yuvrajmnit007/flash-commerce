import { Kafka, logLevel } from 'kafkajs';

const uuid = value => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

export async function applyOrder(db, message) {
  let event;
  try { event = JSON.parse(message.value.toString()); }
  catch { throw new Error('Invalid order JSON'); }
  if (!uuid(event?.id) || !uuid(event.orderId) || message.key?.toString() !== event.orderId) {
    throw new Error('Invalid order identity');
  }
  if (event.eventType === 'ORDER_DRAFTED' && event.schemaVersion === 1) return 'draft';
  if (event.eventType !== 'ORDER_CONFIRMED') throw new Error('Unknown order event');
  // Historical confirmations do not identify the original cart revision.
  if (event.schemaVersion === 1) return 'legacy';
  const { userId, items } = event.payload || {};
  if (event.schemaVersion !== 2 || !uuid(userId) || !Array.isArray(items) || !items.length || items.length > 50 ||
    items.some(line => !uuid(line?.productId) || !Number.isInteger(line.quantity) || line.quantity < 1 ||
      line.quantity > 100 || (line.cartRevision !== null && !uuid(line.cartRevision)))) {
    throw new Error('Invalid confirmation schema');
  }
  const matches = items.filter(line => line.cartRevision !== null)
    .map(({ productId, quantity, cartRevision }) => ({ productId, quantity, revision: cartRevision }));
  return db.$transaction(async tx => {
    // Both writes commit together. Two workers racing on a replay cannot both win.
    const receipt = await tx.processedOrder.createMany({
      data: [{ eventId: event.id, orderId: event.orderId }], skipDuplicates: true,
    });
    if (!receipt.count) return 'duplicate';
    if (!matches.length) return 'legacy';
    const deleted = await tx.cartItem.deleteMany({ where: { userId, OR: matches } });
    return 'removed ' + deleted.count;
  });
}

export function cartConsumer(groupId) {
  const kafka = new Kafka({
    clientId: 'cart-orders',
    brokers: (process.env.KAFKA_BROKERS || '127.0.0.1:9092').split(',').map(s => s.trim()),
    logLevel: logLevel.ERROR,
  });
  return kafka.consumer({
    groupId, allowAutoTopicCreation: false,
    retry: { retries: 4, restartOnFailure: async () => false },
  });
}

export async function consumeOrders(consumer, db, topic, onCommit = () => {}) {
  await consumer.connect();
  await consumer.subscribe({ topic, fromBeginning: true });
  await consumer.run({
    autoCommit: false,
    async eachMessage({ topic, partition, message }) {
      const result = await applyOrder(db, message);
      // The committed position is the NEXT offset. Keep 64-bit offsets exact.
      const offset = (BigInt(message.offset) + 1n).toString();
      await consumer.commitOffsets([{ topic, partition, offset }]);
      onCommit({ partition, offset: message.offset, result });
    },
  });
}
