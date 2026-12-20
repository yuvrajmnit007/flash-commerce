import { reserve, readOrRelease } from '../services/reservations.js';
import { HttpError } from '../db/transaction.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function createReservation(req, res) {
  const body = req.body;
  const idempotencyKey = req.get('Idempotency-Key');
  if (!idempotencyKey || !uuid.test(idempotencyKey)) throw new HttpError(400, 'Idempotency-Key header must be a UUID.');
  if (!body || Array.isArray(body) || typeof body.productId !== 'string' || !uuid.test(body.productId)
      || !Number.isInteger(body.quantity) || body.quantity < 1 || body.quantity > 100) {
    throw new HttpError(400, 'Provide productId UUID and integer quantity between 1 and 100.');
  }
  const result = await reserve({
    userId: req.user.id, productId: body.productId.toLowerCase(),
    quantity: body.quantity, idempotencyKey: idempotencyKey.toLowerCase(),
  });
  res.location(`/api/inventory/reservations/${result.reservation.id}`);
  return res.status(result.replayed ? 200 : 201).json(result);
}

async function handle(req, res, release) {
  if (!uuid.test(req.params.id)) throw new HttpError(400, 'Reservation ID must be a UUID.');
  const reservation = await readOrRelease({ userId: req.user.id, id: req.params.id, release });
  return res.json({ reservation });
}
export const getReservation = (req, res) => handle(req, res, false);
export const releaseReservation = (req, res) => handle(req, res, true);
