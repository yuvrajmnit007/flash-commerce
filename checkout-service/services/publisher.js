import { Kafka, Partitioners, logLevel } from 'kafkajs';

export function checkoutKafka() {
  return new Kafka({
    clientId: 'checkout-outbox',
    brokers: (process.env.KAFKA_BROKERS || '127.0.0.1:9092').split(',').map(s => s.trim()),
    logLevel: logLevel.ERROR, retry: { retries: 4 },
  });
}

export function orderProducer(kafka) {
  return kafka.producer({
    allowAutoTopicCreation: false,
    createPartitioner: Partitioners.DefaultPartitioner,
  });
}

export function orderMessage(row) {
  const { id, orderId, eventType, schemaVersion, occurredAt, payload } = row;
  return { key: orderId, value: JSON.stringify({ id, orderId, eventType, schemaVersion, occurredAt, payload }) };
}

// Run a single ordered relay per topic. No DB transaction spans a Kafka call.
export async function publishPending(db, producer, topic) {
  const rows = await db.outboxEvent.findMany({
    where: { publishedAt: null, topic },
    orderBy: [{ occurredAt: 'asc' }, { eventType: 'asc' }, { id: 'asc' }],
    take: 50,
  });
  for (const row of rows) {
    // A crash after the broker acknowledgement may publish the same event ID again.
    await producer.send({ topic, acks: -1, messages: [orderMessage(row)] });
    await db.outboxEvent.updateMany({
      where: { id: row.id, publishedAt: null }, data: { publishedAt: new Date() },
    });
  }
  return rows.length;
}
