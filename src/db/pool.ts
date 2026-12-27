import { Pool } from 'pg';
import { env } from '../config/env';

export const pool = new Pool({ connectionString: env.DATABASE_URL });

pool.on('error', (error) => {
  console.error('Unexpected PostgreSQL pool error', error);
});

export async function closePool(): Promise<void> {
  if (pool.ended) return;
  await pool.end();
}
