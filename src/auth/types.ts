export const roles = ['customer', 'restaurant', 'rider', 'admin'] as const;

export type Role = (typeof roles)[number];

export interface Actor {
  id: string;
  role: Role;
  token: string;
}

export interface AuthenticatedActor {
  id: string;
  role: Role;
}
