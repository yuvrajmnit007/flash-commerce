import bcrypt from 'bcryptjs';
import { Prisma } from '@prisma/client';
import { prisma } from '../db/prisma.js';
import { randomBytes } from 'node:crypto';
import { COOKIE_NAME, cookieOptions, SESSION_SECONDS, createSessionToken } from '../config/session.js';

// Unknown accounts still perform one password comparison.
const dummyPasswordHash = bcrypt.hashSync(randomBytes(32).toString('hex'), 12);

export async function loginUser(req, res, next) {
  res.set('Cache-Control', 'no-store');
  const { email, password } = req.body ?? {};
  if (typeof email !== 'string' || typeof password !== 'string' ||
      !email.trim() || email.trim().length > 254 || !password || Buffer.byteLength(password, 'utf8') > 72) {
    return res.status(400).json({ error: 'Email and password must be valid strings.' });
  }
  try {
    const user = await prisma.user.findUnique({ where: { email: email.trim().toLowerCase() } });
    const matches = await bcrypt.compare(password, user?.passwordHash ?? dummyPasswordHash);
    if (!user || !matches) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }
    const token = createSessionToken(user.id);
    res.cookie(COOKIE_NAME, token, { ...cookieOptions, maxAge: SESSION_SECONDS * 1000 });
    return res.status(200).json({
      message: 'Login successful.',
      user: { id: user.id, firstName: user.firstName, lastName: user.lastName, email: user.email, role: user.role, createdAt: user.createdAt },
    });
  } catch (error) {
    return next(error);
  }
}

export function getMe(req, res) {
  return res.status(200).json({ user: req.user });
}

export function logoutUser(req, res) {
  res.set('Cache-Control', 'no-store');
  // This removes the browser cookie; it does not revoke copied JWTs.
  res.clearCookie(COOKIE_NAME, cookieOptions);
  return res.status(200).json({ message: 'Logged out.' });
}

export async function registerUser(req, res, next) {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ error: 'A JSON object is required.' });
  }

  const { firstName, lastName, email, password } = body;
  if ([firstName, lastName, email, password].some(value => typeof value !== 'string')) {
    return res.status(400).json({ error: 'firstName, lastName, email and password must be strings.' });
  }

  const normalizedFirstName = firstName.trim();
  const normalizedLastName = lastName.trim();
  const normalizedEmail = email.trim().toLowerCase();

  if ([normalizedFirstName, normalizedLastName].some(name => name.length < 1 || name.length > 100)) {
    return res.status(400).json({ error: 'Names must contain between 1 and 100 characters.' });
  }
  if (normalizedEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    return res.status(400).json({ error: 'A valid email address is required.' });
  }
  // Do not trim passwords. Reject input bcrypt would silently truncate.
  if (Array.from(password).length < 8 || Buffer.byteLength(password, 'utf8') > 72) {
    return res.status(400).json({ error: 'Password must contain at least 8 characters and at most 72 UTF-8 bytes.' });
  }

  try {
    const passwordHash = await bcrypt.hash(password, 12);
    const user = await prisma.user.create({
      data: {
        firstName: normalizedFirstName,
        lastName: normalizedLastName,
        email: normalizedEmail,
        passwordHash,
        // Public registration never accepts a role supplied by the caller.
        role: 'CUSTOMER',
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        role: true,
        createdAt: true,
      },
    });
    return res.status(201).json({ message: 'User registered successfully.', user });
  } catch (error) {
    // The database unique constraint also handles simultaneous registrations.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return res.status(409).json({ error: 'Email is already registered.' });
    }
    return next(error);
  }
}
