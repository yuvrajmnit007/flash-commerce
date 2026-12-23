// Prisma supplies event ID, order ID, version and time on the outbox row.
// Keep cookies, gateway identifiers and payment details out of the payload.
export function draftedEvent(snapshot) {
  return {
    eventType: 'ORDER_DRAFTED',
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
    payload: {
      userId: order.userId,
      draftCreatedAt: order.createdAt.toISOString(),
      currency: order.currency,
      subtotal: order.subtotal.toFixed(2),
      items: order.items.map(({ productId, quantity }) => ({ productId, quantity })),
    },
  };
}
