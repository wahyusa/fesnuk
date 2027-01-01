import { describe, expect, it } from 'vitest';
import { getConfiguredOAuthProviders, resolveAuthEnv } from '../src/lib/env';

function makeEnv(overrides: Partial<Record<keyof Env, string>> = {}): Env {
	return {
		ASSETS: {} as Fetcher,
		DB: {} as D1Database,
		BETTER_AUTH_SECRET: '0123456789abcdef0123456789abcdef',
		BETTER_AUTH_URL: 'http://localhost:4321/',
		GITHUB_CLIENT_ID: 'placeholder_github_client_id',
		GITHUB_CLIENT_SECRET: 'placeholder_github_client_secret',
		GOOGLE_CLIENT_ID: 'placeholder_google_client_id',
		GOOGLE_CLIENT_SECRET: 'placeholder_google_client_secret',
		RESEND_API_KEY: 'placeholder_resend_api_key',
		EMAIL_FROM: 'fesnuk <noreply@fesn.uk>',
		EMAIL_REPLY_TO: 'support@fesn.uk',
		...overrides,
	} as Env;
}

describe('resolveAuthEnv & getConfiguredOAuthProviders', () => {
	it('normalizes trailing slashes on BETTER_AUTH_URL and disables placeholder OAuth providers', () => {
		const env = makeEnv({ BETTER_AUTH_URL: 'https://fesnuk.example.com///' });

		const resolved = resolveAuthEnv(env);
		expect(resolved.baseURL).toBe('https://fesnuk.example.com');
		expect(resolved.github).toBeNull();
		expect(resolved.google).toBeNull();
		expect(resolved.email).toEqual({
			resendApiKey: null,
			from: 'fesnuk <noreply@fesn.uk>',
			replyTo: 'support@fesn.uk',
			allowConsoleFallback: false,
		});
		expect(getConfiguredOAuthProviders(env)).toEqual({
			github: false,
			google: false,
		});
	});

	it('rejects missing, short, or unmodified .env.example BETTER_AUTH_SECRET values', () => {
		expect(() => resolveAuthEnv(makeEnv({ BETTER_AUTH_SECRET: '' }))).toThrow(
			/Invalid BETTER_AUTH_SECRET/,
		);
		expect(() => resolveAuthEnv(makeEnv({ BETTER_AUTH_SECRET: 'too-short-secret' }))).toThrow(
			/Invalid BETTER_AUTH_SECRET/,
		);
		expect(() =>
			resolveAuthEnv(
				makeEnv({
					BETTER_AUTH_SECRET: 'replace-with-at-least-32-chars-random-secret',
				}),
			),
		).toThrow(/Invalid BETTER_AUTH_SECRET/);
	});

	it('rejects missing, malformed, or non-http(s) BETTER_AUTH_URL values', () => {
		expect(() => resolveAuthEnv(makeEnv({ BETTER_AUTH_URL: '   ' }))).toThrow(
			/Missing BETTER_AUTH_URL/,
		);
		expect(() => resolveAuthEnv(makeEnv({ BETTER_AUTH_URL: 'not-a-valid-url' }))).toThrow(
			/Invalid BETTER_AUTH_URL/,
		);
		expect(() => resolveAuthEnv(makeEnv({ BETTER_AUTH_URL: 'ftp://example.com' }))).toThrow(
			/protocol must be http: or https:/,
		);
	});

	it('enables GitHub while keeping Google disabled as a placeholder when only GitHub is configured', () => {
		const env = makeEnv({
			GITHUB_CLIENT_ID: '  Iv23liExampleClientId  ',
			GITHUB_CLIENT_SECRET: '  gh_secret_value  ',
		});

		const resolved = resolveAuthEnv(env);
		expect(resolved.github).toEqual({
			clientId: 'Iv23liExampleClientId',
			clientSecret: 'gh_secret_value',
		});
		expect(resolved.google).toBeNull();
		expect(getConfiguredOAuthProviders(env)).toEqual({
			github: true,
			google: false,
		});
	});

	it('throws an explicit error when an OAuth provider is only partially configured', () => {
		expect(() =>
			resolveAuthEnv(
				makeEnv({
					GITHUB_CLIENT_ID: 'Iv23liExampleClientId',
					GITHUB_CLIENT_SECRET: 'placeholder_github_client_secret',
				}),
			),
		).toThrow(/Incomplete GitHub OAuth configuration/);

		expect(() =>
			resolveAuthEnv(
				makeEnv({
					GOOGLE_CLIENT_ID: '',
					GOOGLE_CLIENT_SECRET: 'GOCSPX-real-google-secret',
				}),
			),
		).toThrow(/Incomplete Google OAuth configuration/);
	});
});
