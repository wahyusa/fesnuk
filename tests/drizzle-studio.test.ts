import { existsSync } from 'node:fs';
import { createClient } from '@libsql/client';
import { describe, expect, it } from 'vitest';
import drizzleConfig from '../drizzle.config';
import {
	D1_DATABASE_ID,
	deriveMiniflareD1SqliteFilename,
	resolveLocalD1SqlitePath,
	toLibsqlFileUrl,
} from '../src/db/local-d1';

describe('drizzle.config & local D1 Studio credentials', () => {
	it('derives the exact Miniflare D1 SQLite filename instead of metadata.sqlite', () => {
		const filename = deriveMiniflareD1SqliteFilename(D1_DATABASE_ID);

		expect(filename).toBe(
			'56a4bc07ebe50e87b576c88b0939ac6ca80aa7a3172fdcefae87c9dddafc2fd0.sqlite',
		);
		expect(filename).not.toBe('metadata.sqlite');
	});

	it('normalizes Windows and POSIX paths into a libsql file: URL for drizzle-kit studio', () => {
		expect(
			toLibsqlFileUrl('C:\\msys64\\home\\ThinkPad\\fesnuk\\.cloudflare\\state\\db.sqlite'),
		).toBe('file:C:/msys64/home/ThinkPad/fesnuk/.cloudflare/state/db.sqlite');
		expect(toLibsqlFileUrl('file:.cloudflare/state/db.sqlite')).toBe(
			'file:.cloudflare/state/db.sqlite',
		);
	});

	it('honors an explicit override path when provided', () => {
		expect(resolveLocalD1SqlitePath({ overridePath: './tmp/custom.sqlite' })).toBe(
			'./tmp/custom.sqlite',
		);
	});

	it('provides valid sqlite dbCredentials.url in drizzle.config.ts so drizzle-kit studio can connect', async () => {
		expect(drizzleConfig.dialect).toBe('sqlite');
		expect('dbCredentials' in drizzleConfig && drizzleConfig.dbCredentials).toBeDefined();

		const credentials = (drizzleConfig as { dbCredentials: { url: string } }).dbCredentials;
		expect(credentials.url).toMatch(
			/^file:\.cloudflare\/state\/v3\/d1\/miniflare-D1DatabaseObject\/[0-9a-f]{64}\.sqlite$/,
		);

		const localSqlitePath = resolveLocalD1SqlitePath();
		if (existsSync(localSqlitePath)) {
			// Verify `@libsql/client` (used under the hood by `drizzle-kit studio`) can query the local D1 tables.
			const client = createClient({ url: credentials.url });
			try {
				const result = await client.execute(
					"SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('user', 'session', 'account', 'verification') ORDER BY name",
				);
				const tableNames = result.rows.map((row) => String(row.name));
				expect(tableNames).toEqual(['account', 'session', 'user', 'verification']);
			} finally {
				client.close();
			}
		}
	});
});
