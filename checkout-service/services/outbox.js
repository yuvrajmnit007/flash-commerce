export const orderTopic = process.env.KAFKA_ORDER_TOPIC || 'commerce.orders';

// Prisma supplies event ID, order ID, version and time on the outbox row.
// Keep cookies, gateway identifiers and payment details out of the payload.
export function draftedEvent(snapshot) {
  return {
    eventType: 'ORDER_DRAFTED',
    topic: orderTopic,
    payload: {
      currency: snapshot.currency,
      subtotal: snapshot.subtotal,
      lineCount: snapshot.items.length,
    },
  };
}

export function confirmedEvent(order) {
  return {
    orderId: order.id,
    eventType: 'ORDER_CONFIRMED',
    topic: orderTopic,
    schemaVersion: 2,
    payload: {
      userId: order.userId,
      draftCreatedAt: order.createdAt.toISOString(),
      currency: order.currency,
      subtotal: order.subtotal.toFixed(2),
      // Pre-migration orders have no revision. Consumers must leave those lines alone.
      items: order.items.map(({ productId, quantity, cartRevision }) => ({ productId, quantity, cartRevision })),
    },
  };
}
