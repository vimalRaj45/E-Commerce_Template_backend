import { neon } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-http';
import { getEnv } from '../config/env.js';
import * as schema from './schema.js';

let dbInstance: ReturnType<typeof drizzle<typeof schema>> | null = null;

export function getDb() {
  if (dbInstance) return dbInstance;
  const env = getEnv();
  const sql = neon(env.DATABASE_URL);
  dbInstance = drizzle(sql, { schema });
  return dbInstance;
}

export type Database = ReturnType<typeof getDb>;
export { schema };
export type { AddressSnapshot } from './schema.js';
