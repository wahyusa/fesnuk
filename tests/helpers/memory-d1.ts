import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Client, createClient, type InValue } from '@libsql/client';

const MIGRATIONS_DIR = join(process.cwd(), 'migrations');
const STATEMENT_BREAKPOINT = '--> statement-breakpoint';

interface BoundStatement {
	bind(...values: unknown[]): BoundStatement;
	run(): Promise<{ success: true; results: Record<string, unknown>[]; meta: { changes: number } }>;
	all<T = Record<string, unknown>>(): Promise<{
		success: true;
		results: T[];
		meta: { changes: number };
	}>;
	raw<T = unknown[]>(): Promise<T[]>;
	first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
}

function toLibsqlArgs(params: unknown[]): InValue[] {
	return params.map((value) => {
		if (value === undefined) return null;
		return value as InValue;
	});
}

function createPreparedStatement(client: Client, sqlText: string, params: unknown[] = []): BoundStatement {
	const execute = async () => {
		const rs = await client.execute({
			sql: sqlText,
			args: toLibsqlArgs(params),
		});

		const plainRows = rs.rows.map((row) => {
			const record: Record<string, unknown> = {};
			for (const col of rs.columns) {
				record[col] = row[col];
			}
			return record;
		});

		const arrayRows = rs.rows.map((row) => rs.columns.map((col) => row[col]));

		return {
			plainRows,
			arrayRows,
			changes: rs.rowsAffected,
		};
	};

	return {
		bind(...nextValues: unknown[]) {
			return createPreparedStatement(client, sqlText, nextValues);
		},
		async run() {
			const { plainRows, changes } = await execute();
			return {
				success: true,
				results: plainRows,
				meta: { changes },
			};
		},
		async all<T = Record<string, unknown>>() {
			const { plainRows, changes } = await execute();
			return {
				success: true,
				results: plainRows as T[],
				meta: { changes },
			};
		},
		async raw<T = unknown[]>() {
			const { arrayRows } = await execute();
			return arrayRows as T[];
		},
		async first<T = Record<string, unknown>>(colName?: string) {
			const { plainRows } = await execute();
			const row = plainRows[0];
			if (!row) return null;
			if (colName) return (row[colName] as T) ?? null;
			return row as T;
		},
	};
}

export interface MemoryD1Harness {
	d1: D1Database;
	close: () => void;
}

/**
 * Creates an isolated in-memory SQLite database implementing Cloudflare's `D1Database`
 * contract (used by `drizzle-orm/d1` and `@better-auth/drizzle-adapter`) and applies
 * all project SQL migrations from `./migrations/*.sql`.
 */
export async function createMigratedMemoryD1(): Promise<MemoryD1Harness> {
	const client = createClient({ url: ':memory:' });
	await client.execute('PRAGMA foreign_keys = ON;');

	const migrationFiles = readdirSync(MIGRATIONS_DIR)
		.filter((file) => file.endsWith('.sql'))
		.sort();

	for (const filename of migrationFiles) {
		const rawSql = readFileSync(join(MIGRATIONS_DIR, filename), 'utf-8');
		const statements = rawSql
			.split(STATEMENT_BREAKPOINT)
			.map((stmt) => stmt.trim())
			.filter((stmt) => stmt.length > 0);

		for (const statement of statements) {
			await client.execute(statement);
		}
	}

	const d1 = {
		prepare(query: string) {
			return createPreparedStatement(client, query);
		},
		async batch(statements: BoundStatement[]) {
			const results = [];
			for (const stmt of statements) {
				results.push(await stmt.all());
			}
			return results;
		},
		async exec(query: string) {
			const lines = query
				.split(';')
				.map((s) => s.trim())
				.filter(Boolean);
			for (const line of lines) {
				await client.execute(line);
			}
			return { count: lines.length, duration: 0 };
		},
		withSession() {
			return this;
		},
		async dump() {
			return new ArrayBuffer(0);
		},
	} as unknown as D1Database;

	return {
		d1,
		close: () => client.close(),
	};
}
