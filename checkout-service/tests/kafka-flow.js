import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { checkoutKafka, orderProducer, publishPending, orderMessage } from '../services/publisher.js';
import { applyOrder, cartConsumer, consumeOrders } from '../../cart-service/workers/orderEvents.js';

async function waitFor(check) {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (check()) return;
    await delay(100);
  }
  assert.fail('Timed out waiting for Kafka delivery');
}

// Reuse the paid, three-product fixture. Test topics never mix with practice data.
export async function kafkaFlow({ prisma, cartDb, topic, cookie, ids }) {
  const kafka = checkoutKafka();
  const admin = kafka.admin();
  const producer = orderProducer(kafka);
  const confirmation = await prisma.outboxEvent.findFirstOrThrow({ where: { topic, eventType: 'ORDER_CONFIRMED' } });
  const { userId, items } = confirmation.payload;
  assert.equal(confirmation.schemaVersion, 2);
  const cart = () => cartDb.cartItem.findMany({ where: { userId }, orderBy: { productId: 'asc' } });
  const group = topic + '-cart';
  let consumer = cartConsumer(group);
  const results = [];
  const start = () => consumeOrders(consumer, cartDb, topic, info => results.push(info));
  const message = orderMessage(confirmation);
  const receipt = { eventId: confirmation.id };
  try {
    await admin.connect();
    await admin.createTopics({ topics: [{ topic, numPartitions: 3, replicationFactor: 1 }] });
    await producer.connect();
    assert.equal((await cart()).length, 3);
    assert.ok(items.every(item => item.cartRevision));
    await assert.rejects(applyOrder(cartDb, { ...message, key: 'wrong' }), /identity/);
    await assert.rejects(applyOrder(cartDb, { ...message, value: '{}' }), /identity/);
    assert.equal(await applyOrder(cartDb, orderMessage({ ...confirmation, schemaVersion: 1 })), 'legacy');
    assert.equal(await cartDb.processedOrder.count({ where: receipt }), 0);

    // Same quantity PUT and delete/re-add must both survive a delayed confirmation.
    for (const productId of ids.slice(1)) {
      const url = 'http://127.0.0.1:5102/api/cart/items/' + productId;
      const headers = { Cookie: cookie, 'Content-Type': 'application/json' };
      const line = items.find(item => item.productId === productId);
      if (productId === ids[2]) assert.equal((await fetch(url, { method: 'DELETE', headers })).status, 204);
      const res = await fetch(url, { method: 'PUT', headers, body: JSON.stringify({ quantity: line.quantity }) });
      assert.equal(res.status, 200);
      assert.notEqual((await res.json()).item.revision, line.cartRevision);
    }
    const edited = (await cart()).filter(line => line.productId !== ids[0]);
    const before = await cart();
    // Fail the real transaction after the receipt and deletion, before commit.
    const fault = {
      $transaction: fn => cartDb.$transaction(async tx => {
        assert.equal(await fn(tx), 'removed 1');
        throw Error('rollback fixture');
      }),
    };
    await assert.rejects(applyOrder(fault, message), /rollback fixture/);
    assert.deepEqual(await cart(), before);
    assert.equal(await cartDb.processedOrder.count({ where: receipt }), 0);

    // Broker accepted it, but the publisher never saw a successful return.
    const lostAck = { async send(request) {
      const ack = await producer.send(request);
      if (JSON.parse(request.messages[0].value).id === confirmation.id) throw Error('lost ack');
      return ack;
    } };
    await assert.rejects(publishPending(prisma, lostAck, topic), /lost ack/);
    assert.equal((await prisma.outboxEvent.findUniqueOrThrow({ where: { id: confirmation.id } })).publishedAt, null);
    assert.equal((await cart()).length, 3);
    await start();
    await waitFor(() => results.some(r => r.result === 'removed 1'));
    assert.deepEqual(await cart(), edited);
    await consumer.disconnect();
    const first = results.find(r => r.result === 'removed 1');
    assert.ok(results.some(r => r.result === 'draft' && r.partition === first.partition && BigInt(r.offset) < BigInt(first.offset)));

    // Publish again while Cart is offline. Resume the same group and process the duplicate.
    assert.equal(await publishPending(prisma, producer, topic), 1);
    assert.equal(await publishPending(prisma, producer, topic), 0);
    assert.equal(await prisma.outboxEvent.count({ where: { topic, publishedAt: null } }), 0);
    consumer = cartConsumer(group);
    await start();
    await waitFor(() => results.some(r => r.result === 'duplicate'));
    const replay = results.find(r => r.result === 'duplicate');
    assert.equal(replay.partition, first.partition);
    assert.equal(BigInt(replay.offset), BigInt(first.offset) + 1n);
    const [saved] = await admin.fetchOffsets({ groupId: group, topics: [topic] });
    const committed = saved.partitions.find(p => p.partition === replay.partition);
    assert.equal(BigInt(committed.offset), BigInt(replay.offset) + 1n);
    assert.equal(results.filter(r => r.result === 'duplicate').length, 1);
    assert.equal(results.filter(r => r.result === 'removed 1').length, 1);
    assert.equal(await cartDb.processedOrder.count({ where: receipt }), 1);
    assert.deepEqual(await cart(), edited);
  } finally {
    await consumer.disconnect();
    await producer.disconnect();
    await cartDb.processedOrder.deleteMany({ where: receipt });
    try {
      await admin.deleteGroups([group]);
      await admin.deleteTopics({ topics: [topic] });
    } finally { await admin.disconnect(); }
  }
}
