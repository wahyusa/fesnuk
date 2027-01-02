import { createHash, randomUUID } from 'node:crypto';
import { createClient, type Client } from '@libsql/client';
import type { Page } from '@playwright/test';
import { resolveLocalD1SqlitePath, toLibsqlFileUrl } from '../../src/db/local-d1';
import { hashWorkerPassword } from '../../src/lib/password';

try {
	process.loadEnvFile('.env');
} catch {
	// No local .env file present; rely on process environment variables.
}

export interface E2eMidtransEnv {
	serverKey: string | null;
	isProduction: boolean;
}

export interface SeededE2eUser {
	id: string;
	email: string;
	name: string;
	password: string;
	username: string | null;
	userNumber: number;
}

function isPlaceholder(value: string | undefined): boolean {
	if (!value) return true;
	const trimmed = value.trim();
	return trimmed.length === 0 || trimmed.toLowerCase().startsWith('placeholder_');
}

export function getE2eMidtransEnv(): E2eMidtransEnv {
	const rawKey = process.env.MIDTRANS_SERVER_KEY;
	const isProduction =
		(process.env.MIDTRANS_IS_PRODUCTION ?? '').trim().toLowerCase() === 'true';

	return {
		serverKey: isPlaceholder(rawKey) ? null : rawKey!.trim(),
		isProduction,
	};
}

export function signMidtransWebhook(params: {
	orderId: string;
	statusCode: string;
	grossAmount: string;
	serverKey: string;
}): string {
	return createHash('sha512')
		.update(
			`${params.orderId}${params.statusCode}${params.grossAmount}${params.serverKey}`,
		)
		.digest('hex');
}

async function withLocalD1<T>(fn: (client: Client) => Promise<T>): Promise<T> {
	const sqlitePath = resolveLocalD1SqlitePath({ rootDir: process.cwd() });
	const client = createClient({ url: toLibsqlFileUrl(sqlitePath) });
	try {
		await client.execute('PRAGMA foreign_keys = ON;');
		await client.execute('PRAGMA busy_timeout = 5000;');
		return await fn(client);
	} finally {
		client.close();
	}
}

export async function seedE2eUser(params: {
	name: string;
	email: string;
	password: string;
	username?: string | null;
	displayUsername?: string | null;
	role?: 'user' | 'admin';
}): Promise<SeededE2eUser> {
	const id = `e2e-user-${randomUUID()}`;
	const now = Date.now();
	const passwordHash = await hashWorkerPassword(params.password);
	const normalizedUsername = params.username ? params.username.toLowerCase() : null;
	const displayUsername = normalizedUsername
		? (params.displayUsername ?? params.username!)
		: null;
	const role = params.role ?? 'user';

	return withLocalD1(async (client) => {
		const seqResult = await client.execute({
			sql: 'INSERT INTO user_number_seq (allocated_at) VALUES (?)',
			args: [now],
		});
		const userNumber = Number(seqResult.lastInsertRowid);

		await client.execute({
			sql: `INSERT INTO user (
				id, name, email, email_verified, username, display_username, user_number, role, created_at, updated_at
			) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
			args: [
				id,
				params.name,
				params.email,
				normalizedUsername,
				displayUsername,
				userNumber,
				role,
				now,
				now,
			],
		});

		await client.execute({
			sql: `INSERT INTO account (
				id, account_id, provider_id, user_id, password, created_at, updated_at
			) VALUES (?, ?, 'credential', ?, ?, ?, ?)`,
			args: [`e2e-cred-${randomUUID()}`, id, id, passwordHash, now, now],
		});

		await client.execute({
			sql: `INSERT INTO account (
				id, account_id, provider_id, user_id, created_at, updated_at
			) VALUES (?, ?, 'github', ?, ?, ?)`,
			args: [`e2e-gh-${randomUUID()}`, `gh-${id}`, id, now, now],
		});

		return {
			id,
			email: params.email,
			name: params.name,
			password: params.password,
			username: normalizedUsername,
			userNumber,
		};
	});
}

export async function seedPendingCourseOrder(params: {
	orderId: string;
	userId: string;
	courseSlug: string;
	amountIdr: number;
}): Promise<void> {
	const now = Date.now();
	const expiresAt = now + 15 * 60_000;

	await withLocalD1(async (client) => {
		await client.execute({
			sql: `INSERT INTO course_order (
				id, user_id, course_slug, amount_idr, provider, provider_ref, qr_string, qr_url, status, expires_at, created_at
			) VALUES (?, ?, ?, ?, 'midtrans', ?, '000201010212-E2E-QRIS', '/favicon.svg', 'pending', ?, ?)`,
			args: [
				params.orderId,
				params.userId,
				params.courseSlug,
				params.amountIdr,
				`e2e-tx-${params.orderId}`,
				expiresAt,
				now,
			],
		});
	});
}

export async function setCertificateVersion(params: {
	userId: string;
	courseSlug: string;
	certifiedVersion: number;
}): Promise<void> {
	await withLocalD1(async (client) => {
		await client.execute({
			sql: `UPDATE course_certificate
				SET certified_version = ?, patched_at = NULL
				WHERE user_id = ? AND course_slug = ?`,
			args: [params.certifiedVersion, params.userId, params.courseSlug],
		});
	});
}

export async function cleanupE2eUser(userId: string): Promise<void> {
	await withLocalD1(async (client) => {
		await client.execute({
			sql: 'DELETE FROM user WHERE id = ?',
			args: [userId],
		});
	});
}

export async function signInWithPassword(
	page: Page,
	params: { identifier: string; password: string },
): Promise<void> {
	await page.goto('/login');
	await page.locator('#signin-identifier').fill(params.identifier);
	await page.locator('#signin-password').fill(params.password);
	await page.locator('#email-signin-btn').click();
	await page.waitForURL((url) => !url.pathname.endsWith('/login'), {
		timeout: 15_000,
	});
}
