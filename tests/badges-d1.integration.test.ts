import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, schema } from '../src/db/index';
import { createAuth } from '../src/lib/auth';
import {
	awardBadgeIfMissing,
	isAdminUser,
	listUserBadges,
} from '../src/lib/badge-awards';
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

describe('Roles & Badges D1 integration', () => {
	let harness: MemoryD1Harness;

	beforeEach(async () => {
		harness = await createMigratedMemoryD1();
	});

	afterEach(() => {
		harness.close();
	});

	it('assigns admin to User #1, user role to #2+, awards Early Supporter up to #50, and never auto-awards TOP 1 Curiosity', async () => {
		const auth = createAuth(buildRuntimeEnv(harness.d1));
		const ctx = await auth.$context;
		const db = createDb(harness.d1);

		const first = await ctx.internalAdapter.createUser<{ role?: string; userNumber?: number }>({
			name: 'Founder',
			email: 'founder@example.com',
			emailVerified: true,
		}, { method: 'email-password' });
		const second = await ctx.internalAdapter.createUser<{ role?: string; userNumber?: number }>({
			name: 'Member Two',
			email: 'two@example.com',
			emailVerified: true,
		}, { method: 'email-password' });

		expect(first.userNumber).toBe(1);
		expect(first.role).toBe('admin');
		expect(isAdminUser(first)).toBe(true);

		expect(second.userNumber).toBe(2);
		expect(second.role).toBe('user');
		expect(isAdminUser(second)).toBe(false);

		const firstBadges = await listUserBadges(db, first.id);
		expect(firstBadges.map((b) => b.slug)).toEqual(['early_supporter']);
		// Post-migration users must never automatically receive `top_1_curiosity`
		expect(firstBadges.map((b) => b.slug)).not.toContain('top_1_curiosity');

		// Advance sequence to 50 and verify #50 gets Early Supporter while #51 does not
		await db.insert(schema.userNumberSeq).values({ number: 49 });

		const fiftieth = await ctx.internalAdapter.createUser({
			name: 'Member Fifty',
			email: 'fifty@example.com',
			emailVerified: true,
		}, { method: 'email-password' });
		const fiftyFirst = await ctx.internalAdapter.createUser({
			name: 'Member Fifty-One',
			email: 'fiftyone@example.com',
			emailVerified: true,
		}, { method: 'email-password' });

		expect(fiftieth.userNumber).toBe(50);
		expect((await listUserBadges(db, fiftieth.id)).map((b) => b.slug)).toEqual([
			'early_supporter',
		]);

		expect(fiftyFirst.userNumber).toBe(51);
		expect(await listUserBadges(db, fiftyFirst.id)).toEqual([]);
	});

	it('prevents clients from escalating role via /update-user, awards badges idempotently, and cascades on user delete', async () => {
		const auth = createAuth(buildRuntimeEnv(harness.d1));
		const ctx = await auth.$context;
		const db = createDb(harness.d1);

		await ctx.internalAdapter.createUser({
			name: 'Admin One',
			email: 'admin@example.com',
			emailVerified: true,
		}, { method: 'email-password' });
		const member = await ctx.internalAdapter.createUser({
			name: 'Regular Member',
			email: 'member@example.com',
			emailVerified: true,
		}, { method: 'email-password' });
		expect(member.role).toBe('user');

		const session = await ctx.internalAdapter.createSession(member.id, false);
		const { serializeSignedCookie } = await import('better-call');
		const cookieHeader = (
			await serializeSignedCookie(
				ctx.authCookies.sessionToken.name,
				session.token,
				ctx.secret,
				ctx.authCookies.sessionToken.attributes,
			)
		).split(';')[0]!;

		// Attempting to pass `role: "admin"` (`input: false`) must be rejected with 400
		const escalateRes = await auth.handler(
			new Request('http://localhost:4321/api/auth/update-user', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					origin: 'http://localhost:4321',
					cookie: cookieHeader,
				},
				body: JSON.stringify({ role: 'admin' }),
			}),
		);
		expect(escalateRes.status).toBe(400);

		const [storedMember] = await db
			.select()
			.from(schema.user)
			.where(eq(schema.user.id, member.id));
		expect(storedMember?.role).toBe('user');

		// Idempotent manual/webhook badge award (e.g. `course_backer`)
		await awardBadgeIfMissing(db, {
			userId: member.id,
			badgeSlug: 'course_backer',
		});
		await awardBadgeIfMissing(db, {
			userId: member.id,
			badgeSlug: 'course_backer',
		});

		const badges = await listUserBadges(db, member.id);
		expect(badges.map((b) => b.slug)).toEqual(['early_supporter', 'course_backer']);

		// Deleting the user cascades `user_badge` rows
		await db.delete(schema.user).where(eq(schema.user.id, member.id));
		expect(
			await db
				.select()
				.from(schema.userBadge)
				.where(eq(schema.userBadge.userId, member.id)),
		).toHaveLength(0);
	});
});
