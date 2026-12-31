import { drizzle, type DrizzleD1Database } from 'drizzle-orm/d1';
import * as schema from './schema/index';

export type Database = DrizzleD1Database<typeof schema>;

/**
 * Creates a request-scoped Drizzle D1 client.
 * Avoid storing D1 handles in module-level singletons across requests in Cloudflare Workers.
 */
export function createDb(d1: D1Database): Database {
	return drizzle(d1, { schema });
}

export { schema };
