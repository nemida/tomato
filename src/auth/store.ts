import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Role } from './types';

interface UserRecord {
  id: string;
  email: string;
  passwordHash: Buffer;
  salt: Buffer;
  role: Role;
}

export interface PublicUser {
  id: string;
  email: string;
  role: Role;
}

const usersByEmail = new Map<string, UserRecord>();

export function createUser(email: string, password: string, role: Role): PublicUser | undefined {
  const normalizedEmail = email.trim().toLowerCase();
  if (usersByEmail.has(normalizedEmail)) return undefined;
  const salt = randomBytes(16);
  const user: UserRecord = {
    id: randomBytes(16).toString('hex'),
    email: normalizedEmail,
    salt,
    passwordHash: scryptSync(password, salt, 64),
    role
  };
  usersByEmail.set(normalizedEmail, user);
  return { id: user.id, email: user.email, role: user.role };
}

export function verifyCredentials(email: string, password: string): PublicUser | undefined {
  const user = usersByEmail.get(email.trim().toLowerCase());
  if (!user) return undefined;
  const candidate = scryptSync(password, user.salt, 64);
  if (!timingSafeEqual(candidate, user.passwordHash)) return undefined;
  return { id: user.id, email: user.email, role: user.role };
}

export function clearUsersForTests(): void {
  usersByEmail.clear();
}
