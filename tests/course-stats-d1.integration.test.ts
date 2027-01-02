import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, schema } from '../src/db/index';
import { createAuth } from '../src/lib/auth';
import {
	getAllCoursesCatalogCounts,
	getCourseDetailStats,
} from '../src/lib/course-stats';
import { createMigratedMemoryD1, type MemoryD1Harness } from './helpers/memory-d1';

function buildRuntimeEnv(d1: D1Database): Env {
	return {
		ASSETS: {} as Fetcher,
		DB: d1,
		BETTER_AUTH_SECRET: '0123456789abcdef0123456789abcdef',
		BETTER_AUTH_URL: 'http://localhost:4321',
		GITHUB_CLIENT_ID: 'Iv23liTestGithubClientId',
		GITHUB_CLIENT_SECRET: 'test_github_client_secret',
		GOOGLE_CLIENT_ID: 'placeholder_google_client_id',
		GOOGLE_CLIENT_SECRET: 'placeholder_google_client_secret',
		RESEND_API_KEY: 'placeholder_resend_api_key',
		EMAIL_FROM: 'PT Fesnuk Rajin Skrol <noreply@fesn.uk>',
		EMAIL_REPLY_TO: 'support@fesn.uk',
	} as Env;
}

describe('Course D1 orders, enrollments & aggregate stats', () => {
	let harness: MemoryD1Harness;

	beforeEach(async () => {
		harness = await createMigratedMemoryD1();
	});

	afterEach(() => {
		harness.close();
	});

	it('counts only paid orders toward the 69-sales unlock target and separates enrolled vs finished members without exposing emails', async () => {
		const auth = createAuth(buildRuntimeEnv(harness.d1));
		const ctx = await auth.$context;
		const db = createDb(harness.d1);

		const alice = await ctx.internalAdapter.createUser({
			name: 'Alice',
			email: 'alice-private@example.com',
			emailVerified: true,
			username: 'alice',
			displayUsername: 'Alice',
		}, { method: 'email-password' });
		const bob = await ctx.internalAdapter.createUser({
			name: 'Bob',
			email: 'bob-private@example.com',
			emailVerified: true,
			username: 'bob',
			displayUsername: 'Bob',
		}, { method: 'email-password' });

		const slug = 'astro-cloudflare-from-zero';
		const now = new Date('2027-01-01T10:00:00.000Z');

		// 1 paid order (Alice) + 1 pending order (Bob) -> paidSalesCount must be 1, not 2
		await db.insert(schema.courseOrder).values([
			{
				id: 'ord_paid_1',
				userId: alice.id,
				courseSlug: slug,
				amountIdr: 24_404,
				provider: 'midtrans_qris',
				status: 'paid',
				paidAt: now,
			},
			{
				id: 'ord_pending_2',
				userId: bob.id,
				courseSlug: slug,
				amountIdr: 24_404,
				provider: 'midtrans_qris',
				status: 'pending',
			},
		]);

		// Alice enrolled & finished; Bob enrolled (free/admin preview) & still in progress
		await db.insert(schema.courseEnrollment).values([
			{
				id: 'enr_alice',
				userId: alice.id,
				courseSlug: slug,
				source: 'purchased',
				orderId: 'ord_paid_1',
				enrolledAt: now,
				completedAt: new Date('2027-01-01T11:00:00.000Z'),
			},
			{
				id: 'enr_bob',
				userId: bob.id,
				courseSlug: slug,
				source: 'admin',
				enrolledAt: new Date('2027-01-01T10:30:00.000Z'),
				completedAt: null,
			},
		]);

		const catalogMap = await getAllCoursesCatalogCounts(db);
		expect(catalogMap.get(slug)).toEqual({
			paidSalesCount: 1,
			enrolledCount: 2,
			completedCount: 1,
		});

		const detail = await getCourseDetailStats(db, {
			courseSlug: slug,
			viewerUserId: alice.id,
		});
		expect(detail.paidSalesCount).toBe(1);
		expect(detail.enrolledCount).toBe(2);
		expect(detail.completedCount).toBe(1);
		expect(detail.enrolledMembers).toHaveLength(2);
		expect(detail.finishedMembers).toHaveLength(1);
		expect(detail.finishedMembers[0]?.username).toBe('alice');
		expect(detail.finishedMembers[0]).not.toHaveProperty('email');
		expect(detail.viewerEnrollment?.source).toBe('purchased');
	});
});
