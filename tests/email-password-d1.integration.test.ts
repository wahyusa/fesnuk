import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, schema } from '../src/db/index';
import { createAuth } from '../src/lib/auth';
import { handleSetPasswordRequest } from '../src/lib/set-password';
import { createMigratedMemoryD1, type MemoryD1Harness } from './helpers/memory-d1';

interface CapturedResendEmail {
	from: string;
	reply_to?: string;
	to: string[];
	subject: string;
	text: string;
	html: string;
}

function createCapturingEmailFetcher() {
	const outbox: CapturedResendEmail[] = [];
	const fetcher: typeof fetch = async (_input, init) => {
		const payload = JSON.parse(String(init?.body)) as CapturedResendEmail;
		outbox.push(payload);
		return new Response(JSON.stringify({ id: `re_test_${outbox.length}` }), {
			status: 200,
			headers: { 'Content-Type': 'application/json' },
		});
	};
	return { outbox, fetcher };
}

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
		RESEND_API_KEY: 're_test_api_key_123',
		EMAIL_FROM: 'fesnuk <noreply@fesn.uk>',
		EMAIL_REPLY_TO: 'support@fesn.uk',
	} as Env;
}

function extractUrlFromEmailText(text: string): string {
	const match = text.match(/http:\/\/localhost:4321\/[^\s]+/);
	if (!match) {
		throw new Error(`Expected verification/reset URL in email text:\n${text}`);
	}
	return match[0];
}

describe('Email + password sign-up, verification, password reset & social set-password', () => {
	let harness: MemoryD1Harness;

	beforeEach(async () => {
		harness = await createMigratedMemoryD1();
	});

	afterEach(() => {
		harness.close();
	});

	it('registers with PBKDF2 hash, blocks unverified login, verifies email via Resend link, and signs in', async () => {
		const { outbox, fetcher } = createCapturingEmailFetcher();
		const pendingTasks: Promise<unknown>[] = [];
		const cfContext = {
			waitUntil(p: Promise<unknown>) {
				pendingTasks.push(p);
			},
			passThroughOnException() {},
		} as unknown as ExecutionContext;

		const auth = createAuth(buildRuntimeEnv(harness.d1), cfContext, {
			emailFetcher: fetcher,
		});

		// 1. Sign up with email + password
		const signUpRes = await auth.handler(
			new Request('http://localhost:4321/api/auth/sign-up/email', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					origin: 'http://localhost:4321',
				},
				body: JSON.stringify({
					name: 'Email Pioneer',
					email: 'pioneer@example.com',
					password: 'StrongPassword123!',
					callbackURL: '/',
				}),
			}),
		);
		expect(signUpRes.status).toBe(200);
		const signUpJson = (await signUpRes.json()) as { token: string | null };
		// No session token may be issued prior to email verification
		expect(signUpJson.token).toBeNull();
		await Promise.all(pendingTasks.splice(0));

		expect(outbox).toHaveLength(1);
		expect(outbox[0]?.from).toBe('fesnuk <noreply@fesn.uk>');
		expect(outbox[0]?.reply_to).toBe('support@fesn.uk');
		expect(outbox[0]?.to).toEqual(['pioneer@example.com']);

		// Stored hash in D1 must use our Workers-safe Web Crypto `pbkdf2_sha256$` format
		const db = createDb(harness.d1);
		const [credAccount] = await db.select().from(schema.account);
		expect(credAccount?.providerId).toBe('credential');
		expect(credAccount?.password).toMatch(/^pbkdf2_sha256\$100000\$/);

		// 2. Sign-in before clicking the verification link must be rejected (403)
		const prematureSignIn = await auth.handler(
			new Request('http://localhost:4321/api/auth/sign-in/email', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					origin: 'http://localhost:4321',
				},
				body: JSON.stringify({
					email: 'pioneer@example.com',
					password: 'StrongPassword123!',
				}),
			}),
		);
		expect(prematureSignIn.status).toBe(403);
		await Promise.all(pendingTasks.splice(0));

		// 3. Follow the emailed verification link -> marks emailVerified = true and auto-signs in
		const verifyUrl = extractUrlFromEmailText(outbox[0]!.text);
		const verifyRes = await auth.handler(new Request(verifyUrl, { method: 'GET' }));
		expect([200, 302]).toContain(verifyRes.status);
		expect(verifyRes.headers.get('set-cookie')).toContain('better-auth.session_token=');

		const [verifiedUser] = await db
			.select()
			.from(schema.user)
			.where(eq(schema.user.email, 'pioneer@example.com'));
		expect(verifiedUser?.emailVerified).toBe(true);
		expect(verifiedUser?.userNumber).toBe(1);

		// 4. Subsequent email + password sign-in succeeds
		const validSignIn = await auth.handler(
			new Request('http://localhost:4321/api/auth/sign-in/email', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					origin: 'http://localhost:4321',
				},
				body: JSON.stringify({
					email: 'pioneer@example.com',
					password: 'StrongPassword123!',
				}),
			}),
		);
		expect(validSignIn.status).toBe(200);
	});

	it('completes password reset via emailed link and revokes older sessions', async () => {
		const { outbox, fetcher } = createCapturingEmailFetcher();
		const auth = createAuth(buildRuntimeEnv(harness.d1), undefined, {
			emailFetcher: fetcher,
		});
		const ctx = await auth.$context;

		const passwordHash = await ctx.password.hash('InitialPassword123!');
		const user = await ctx.internalAdapter.createUser({
			name: 'Reset Tester',
			email: 'reset@example.com',
			emailVerified: true,
		});
		await ctx.internalAdapter.linkAccount({
			userId: user.id,
			providerId: 'credential',
			accountId: user.id,
			password: passwordHash,
		});
		await ctx.internalAdapter.createSession(user.id, false);

		// 1. Request password reset
		const reqResetRes = await auth.handler(
			new Request('http://localhost:4321/api/auth/request-password-reset', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					origin: 'http://localhost:4321',
				},
				body: JSON.stringify({
					email: 'reset@example.com',
					redirectTo: '/reset-password',
				}),
			}),
		);
		expect(reqResetRes.status).toBe(200);
		expect(outbox).toHaveLength(1);

		// 2. Click emailed reset callback link -> redirects to `/reset-password?token=...`
		const resetCallbackUrl = extractUrlFromEmailText(outbox[0]!.text);
		const callbackRes = await auth.handler(new Request(resetCallbackUrl, { method: 'GET' }));
		expect(callbackRes.status).toBe(302);
		const redirectLocation = new URL(callbackRes.headers.get('location')!, 'http://localhost:4321');
		expect(redirectLocation.pathname).toBe('/reset-password');
		const resetToken = redirectLocation.searchParams.get('token');
		expect(resetToken).toBeTruthy();

		// 3. Submit new password with token
		const resetRes = await auth.handler(
			new Request('http://localhost:4321/api/auth/reset-password', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					origin: 'http://localhost:4321',
				},
				body: JSON.stringify({
					token: resetToken,
					newPassword: 'BrandNewPassword456!',
				}),
			}),
		);
		expect(resetRes.status).toBe(200);

		// Old sessions must be revoked (`revokeSessionsOnPasswordReset: true`)
		const db = createDb(harness.d1);
		const remainingSessions = await db.select().from(schema.session);
		expect(remainingSessions).toHaveLength(0);

		// Old password fails, new password succeeds
		const oldLogin = await auth.handler(
			new Request('http://localhost:4321/api/auth/sign-in/email', {
				method: 'POST',
				headers: { 'content-type': 'application/json', origin: 'http://localhost:4321' },
				body: JSON.stringify({ email: 'reset@example.com', password: 'InitialPassword123!' }),
			}),
		);
		expect(oldLogin.status).toBe(401);

		const newLogin = await auth.handler(
			new Request('http://localhost:4321/api/auth/sign-in/email', {
				method: 'POST',
				headers: { 'content-type': 'application/json', origin: 'http://localhost:4321' },
				body: JSON.stringify({ email: 'reset@example.com', password: 'BrandNewPassword456!' }),
			}),
		);
		expect(newLogin.status).toBe(200);
	});

	it('lets a GitHub-first user add a password via handleSetPasswordRequest and guards against CSRF & duplicate set', async () => {
		const auth = createAuth(buildRuntimeEnv(harness.d1));
		const ctx = await auth.$context;

		const ghUser = await ctx.internalAdapter.createUser({
			name: 'Wahyu',
			email: 'wahyu@example.com',
			emailVerified: true,
		});
		await ctx.internalAdapter.createAccount({
			userId: ghUser.id,
			providerId: 'github',
			accountId: 'gh_1',
		});

		const session = await ctx.internalAdapter.createSession(ghUser.id, false);
		const { serializeSignedCookie } = await import('better-call');
		const cookieHeader = (
			await serializeSignedCookie(
				ctx.authCookies.sessionToken.name,
				session.token,
				ctx.secret,
				ctx.authCookies.sessionToken.attributes,
			)
		).split(';')[0]!;

		// Cross-origin CSRF attempt must be rejected with 403
		const csrfRes = await handleSetPasswordRequest(
			new Request('http://localhost:4321/api/account/set-password', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					origin: 'https://evil.example',
					cookie: cookieHeader,
				},
				body: JSON.stringify({ newPassword: 'AddedPassword123!' }),
			}),
			auth,
		);
		expect(csrfRes.status).toBe(403);

		// Valid same-origin request adds credential account row to the existing GitHub user
		const setRes = await handleSetPasswordRequest(
			new Request('http://localhost:4321/api/account/set-password', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					origin: 'http://localhost:4321',
					cookie: cookieHeader,
				},
				body: JSON.stringify({ newPassword: 'AddedPassword123!' }),
			}),
			auth,
		);
		expect(setRes.status).toBe(200);

		// Calling set-password again once a password exists must fail (400 PASSWORD_ALREADY_SET)
		const duplicateSetRes = await handleSetPasswordRequest(
			new Request('http://localhost:4321/api/account/set-password', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					origin: 'http://localhost:4321',
					cookie: cookieHeader,
				},
				body: JSON.stringify({ newPassword: 'AnotherPassword123!' }),
			}),
			auth,
		);
		expect(duplicateSetRes.status).toBe(400);

		// Now the GitHub-first user can sign in with Email + Password into the exact same User #1 account!
		const emailLogin = await auth.handler(
			new Request('http://localhost:4321/api/auth/sign-in/email', {
				method: 'POST',
				headers: { 'content-type': 'application/json', origin: 'http://localhost:4321' },
				body: JSON.stringify({
					email: 'wahyu@example.com',
					password: 'AddedPassword123!',
				}),
			}),
		);
		expect(emailLogin.status).toBe(200);
		const loginJson = (await emailLogin.json()) as { user: { id: string; userNumber: number } };
		expect(loginJson.user.id).toBe(ghUser.id);
		expect(loginJson.user.userNumber).toBe(1);
	});
});
