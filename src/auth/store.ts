import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { pool } from '../db/pool';
import type { Role } from './types';

export interface PublicUser {
  id: string;
  email: string;
  role: Role;
}

export async function createUser(email: string, password: string, role: Role): Promise<PublicUser | undefined> {
  const normalizedEmail = email.trim().toLowerCase();
  const id = randomBytes(16).toString('hex');
  const salt = randomBytes(16);
  const passwordHash = scryptSync(password, salt, 64);
  const storedHash = `${salt.toString('hex')}:${passwordHash.toString('hex')}`;

  const result = await pool.query<{ id: string; email: string; role: Role }>(
    `INSERT INTO users (id, email, password_hash, role)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (email) DO NOTHING
     RETURNING id, email, role`,
    [id, normalizedEmail, storedHash, role]
  );
  return result.rowCount ? result.rows[0] : undefined;
}

export async function verifyCredentials(email: string, password: string): Promise<PublicUser | undefined> {
  const normalizedEmail = email.trim().toLowerCase();
  const result = await pool.query<{ id: string; email: string; password_hash: string; role: Role }>(
    'SELECT id, email, password_hash, role FROM users WHERE email = $1',
    [normalizedEmail]
  );
  if (!result.rowCount) return undefined;
  const user = result.rows[0];
  const [saltHex, hashHex] = user.password_hash.split(':');
  if (!saltHex || !hashHex) return undefined;
  const candidate = scryptSync(password, Buffer.from(saltHex, 'hex'), 64);
  const expected = Buffer.from(hashHex, 'hex');
  if (candidate.length !== expected.length || !timingSafeEqual(candidate, expected)) return undefined;
  return { id: user.id, email: user.email, role: user.role };
}

export async function clearUsersForTests(): Promise<void> {
  await pool.query('TRUNCATE users');
}
