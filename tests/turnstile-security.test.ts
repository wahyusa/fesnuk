import { describe, expect, it } from 'vitest';
import {
	DEFAULT_TURNSTILE_SITE_KEY,
	resolveTurnstileConfig,
} from '../src/lib/env';
import { applySecurityHeaders } from '../src/lib/security-headers';
import {
	enforceAuthTurnstileGate,
	TURNSTILE_SITEVERIFY_URL,
	verifyTurnstileToken,
} from '../src/lib/turnstile';

describe('Cloudflare Turnstile config, canonical siteverify gate & security headers', () => {
	it('keeps Turnstile disabled when TURNSTILE_SECRET is placeholder and rejects localhost hostnames in production', () => {
		expect(
			resolveTurnstileConfig({
				BETTER_AUTH_URL: 'http://localhost:4321',
				TURNSTILE_SITE_KEY: DEFAULT_TURNSTILE_SITE_KEY,
				TURNSTILE_SECRET: 'placeholder_turnstile_secret',
				TURNSTILE_HOSTNAMES: 'localhost,127.0.0.1',
			}),
		).toBeNull();

		const prodConfig = resolveTurnstileConfig({
			BETTER_AUTH_URL: 'https://fesn.uk',
			TURNSTILE_SITE_KEY: '',
			TURNSTILE_SECRET: '0x4AAAAAA_test_secret_value',
			TURNSTILE_HOSTNAMES: '',
		});
		expect(prodConfig).not.toBeNull();
		expect(prodConfig!.siteKey).toBe(DEFAULT_TURNSTILE_SITE_KEY);
		expect([...prodConfig!.expectedHostnames]).toEqual(['fesn.uk']);

		expect(() =>
			resolveTurnstileConfig({
				BETTER_AUTH_URL: 'https://fesn.uk',
				TURNSTILE_SITE_KEY: DEFAULT_TURNSTILE_SITE_KEY,
				TURNSTILE_SECRET: '0x4AAAAAA_test_secret_value',
				TURNSTILE_HOSTNAMES: 'fesn.uk,localhost',
			}),
		).toThrow(/production deployments must not allow localhost/);
	});

	it('accepts a valid single-use Turnstile token once and rejects replay, action mismatch, hostname mismatch, or siteverify errors', async () => {
		const redeemedTokens = new Set<string>();
		const fakeSiteverify: typeof fetch = async (input, init) => {
			expect(String(input)).toBe(TURNSTILE_SITEVERIFY_URL);
			const params = new URLSearchParams(String(init?.body));
			const token = params.get('response') ?? '';

			if (token === 'throw-network') {
				throw new Error('upstream timeout');
			}
			if (redeemedTokens.has(token)) {
				return Response.json({
					success: false,
					'error-codes': ['timeout-or-duplicate'],
				});
			}
			if (token === 'valid-login-token') {
				redeemedTokens.add(token);
				return Response.json({
					success: true,
					action: 'login',
					hostname: 'fesn.uk',
				});
			}
			if (token === 'valid-register-token') {
				redeemedTokens.add(token);
				return Response.json({
					success: true,
					action: 'register',
					hostname: 'fesn.uk',
				});
			}
			if (token === 'localhost-minted-token') {
				redeemedTokens.add(token);
				return Response.json({
					success: true,
					action: 'login',
					hostname: 'localhost',
				});
			}
			return Response.json({
				success: false,
				'error-codes': ['invalid-input-response'],
			});
		};

		const turnstile = resolveTurnstileConfig({
			BETTER_AUTH_URL: 'https://fesn.uk',
			TURNSTILE_SITE_KEY: DEFAULT_TURNSTILE_SITE_KEY,
			TURNSTILE_SECRET: '0x4AAAAAA_real_test_secret',
			TURNSTILE_HOSTNAMES: 'fesn.uk',
		})!;

		// 1. First request with fresh `valid-login-token` succeeds (returns null)
		const firstLoginReq = new Request('https://fesn.uk/api/auth/sign-in/email', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				'x-captcha-response': 'valid-login-token',
				'cf-connecting-ip': '203.0.113.10',
			},
			body: JSON.stringify({ email: 'user@fesn.uk', password: 'secretPassword123' }),
		});
		expect(
			await enforceAuthTurnstileGate({
				request: firstLoginReq,
				turnstile,
				fetchImpl: fakeSiteverify,
			}),
		).toBeNull();

		// 2. Replaying the same single-use token is rejected with 403
		const replayLoginReq = new Request('https://fesn.uk/api/auth/sign-in/email', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				'x-captcha-response': 'valid-login-token',
			},
			body: JSON.stringify({ email: 'user@fesn.uk', password: 'secretPassword123' }),
		});
		const replayRes = await enforceAuthTurnstileGate({
			request: replayLoginReq,
			turnstile,
			fetchImpl: fakeSiteverify,
		});
		expect(replayRes?.status).toBe(403);

		// 3. Using a `register` token against Google login (which is login-only!) is rejected with 403
		const googleWithRegisterToken = new Request(
			'https://fesn.uk/api/auth/sign-in/social',
			{
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					'x-captcha-response': 'valid-register-token',
				},
				body: JSON.stringify({ provider: 'google', callbackURL: '/' }),
			},
		);
		const googleActionMismatch = await enforceAuthTurnstileGate({
			request: googleWithRegisterToken,
			turnstile,
			fetchImpl: fakeSiteverify,
		});
		expect(googleActionMismatch?.status).toBe(403);

		// 4. Token minted on `localhost` is rejected by `fesn.uk` production allowlist
		const wrongHostVerdict = await verifyTurnstileToken({
			token: 'localhost-minted-token',
			secretKey: turnstile.secretKey,
			expectedActions: ['login'],
			expectedHostnames: turnstile.expectedHostnames,
			fetchImpl: fakeSiteverify,
		});
		expect(wrongHostVerdict).toEqual({
			ok: false,
			reason: 'hostname_mismatch',
		});

		// 5. Upstream siteverify network failure fails closed
		const failClosedVerdict = await verifyTurnstileToken({
			token: 'throw-network',
			secretKey: turnstile.secretKey,
			expectedActions: ['login'],
			expectedHostnames: turnstile.expectedHostnames,
			fetchImpl: fakeSiteverify,
		});
		expect(failClosedVerdict).toEqual({
			ok: false,
			reason: 'siteverify_unreachable',
		});
	});

	it('attaches baseline HTTP security headers and adds HSTS only over HTTPS while preserving Set-Cookie', () => {
		const raw = new Response('ok', { status: 200 });
		raw.headers.append('Set-Cookie', 'a=1; Path=/; HttpOnly');

		const securedHttp = applySecurityHeaders(
			raw,
			new URL('http://localhost:4321/'),
		);
		expect(securedHttp.headers.get('X-Content-Type-Options')).toBe('nosniff');
		expect(securedHttp.headers.get('X-Frame-Options')).toBe('DENY');
		expect(securedHttp.headers.get('Content-Security-Policy')).toContain(
			"frame-ancestors 'none'",
		);
		expect(securedHttp.headers.get('Strict-Transport-Security')).toBeNull();
		expect(securedHttp.headers.get('Set-Cookie')).toContain('a=1');

		const securedHttps = applySecurityHeaders(
			new Response('ok', { status: 200 }),
			new URL('https://fesn.uk/'),
		);
		expect(securedHttps.headers.get('Strict-Transport-Security')).toContain(
			'max-age=31536000',
		);
	});
});
