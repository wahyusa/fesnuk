import { createHash, createHmac } from 'node:crypto';
import { posix, resolve } from 'node:path';

export const D1_DATABASE_ID = '538cfac7-1f0b-4a12-bfe9-b7c8f59aa4f9';
export const D1_MINIFLARE_NAMESPACE = 'miniflare-D1DatabaseObject';

/**
 * Computes the deterministic `<64-hex>.sqlite` filename that Miniflare (`cf --local` and
 * `@cloudflare/vite-plugin`) creates under `.cloudflare/state/v3/d1/miniflare-D1DatabaseObject/`
 * for a given D1 database ID.
 *
 * Deriving the exact object ID avoids fragile `*.sqlite` directory globs that can accidentally
 * pick `metadata.sqlite` or another D1 binding's database, and still works on a fresh clone
 * before `.cloudflare/state` exists (e.g. during `drizzle-kit generate`).
 */
export function deriveMiniflareD1SqliteFilename(databaseId: string = D1_DATABASE_ID): string {
	const key = createHash('sha256').update(D1_MINIFLARE_NAMESPACE).digest();
	const nameHmac = createHmac('sha256', key).update(databaseId).digest().subarray(0, 16);
	const checkHmac = createHmac('sha256', key).update(nameHmac).digest().subarray(0, 16);
	const objectIdHex = Buffer.concat([nameHmac, checkHmac]).toString('hex');
	return `${objectIdHex}.sqlite`;
}

/**
 * Resolves the local Miniflare D1 SQLite file path used by `cf d1 migrations apply --local`
 * and `astro dev`, with an optional `LOCAL_D1_DB_PATH` override.
 */
export function resolveLocalD1SqlitePath(
	options: { rootDir?: string; databaseId?: string; overridePath?: string } = {},
): string {
	const override = options.overridePath?.trim() || process.env.LOCAL_D1_DB_PATH?.trim();
	if (override) {
		return override;
	}

	const filename = deriveMiniflareD1SqliteFilename(options.databaseId ?? D1_DATABASE_ID);
	const relativePosixPath = posix.join(
		'.cloudflare',
		'state',
		'v3',
		'd1',
		D1_MINIFLARE_NAMESPACE,
		filename,
	);

	if (options.rootDir) {
		return resolve(options.rootDir, relativePosixPath);
	}

	return relativePosixPath;
}

/**
 * Formats a filesystem SQLite path into a `file:` URL accepted by `@libsql/client`
 * and `drizzle-kit studio` across Windows and POSIX platforms.
 */
export function toLibsqlFileUrl(sqlitePath: string): string {
	const trimmed = sqlitePath.trim();
	if (trimmed.startsWith('file:')) {
		return trimmed;
	}
	return `file:${trimmed.replace(/\\/g, '/')}`;
}
