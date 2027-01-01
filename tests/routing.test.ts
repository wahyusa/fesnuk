import { describe, expect, it } from 'vitest';
import {
	resolvePercentEncodedProfileRedirect,
	shouldRedirectToOnboarding,
} from '../src/lib/routing';

describe('profile URL canonicalization & onboarding redirect rules', () => {
	it('canonicalizes /%40username requests to /@username while preserving query params', () => {
		expect(
			resolvePercentEncodedProfileRedirect(new URL('https://fesn.uk/%40thinkpad?tab=posts')),
		).toBe('/@thinkpad?tab=posts');

		expect(
			resolvePercentEncodedProfileRedirect(new URL('https://fesn.uk/@thinkpad')),
		).toBeNull();
		expect(resolvePercentEncodedProfileRedirect(new URL('https://fesn.uk/%40'))).toBeNull();
		expect(
			resolvePercentEncodedProfileRedirect(new URL('https://fesn.uk/%40/evil.com')),
		).toBeNull();
	});

	it('redirects signed-in users without a username on app pages without trapping API, assets, or /@profiles', () => {
		expect(
			shouldRedirectToOnboarding({
				method: 'GET',
				pathname: '/',
				hasUser: true,
				username: null,
			}),
		).toBe(true);

		// Already has username -> no redirect
		expect(
			shouldRedirectToOnboarding({
				method: 'GET',
				pathname: '/',
				hasUser: true,
				username: 'thinkpad',
			}),
		).toBe(false);

		// Exempt paths & methods -> no redirect loop
		for (const exempt of [
			'/onboarding',
			'/reset-password',
			'/cert/FSK-ABCD-EFGH',
			'/terms',
			'/contact',
			'/api/auth/update-user',
			'/@someone',
			'/_astro/app.js',
			'/favicon.svg',
		]) {
			expect(
				shouldRedirectToOnboarding({
					method: 'GET',
					pathname: exempt,
					hasUser: true,
					username: null,
				}),
			).toBe(false);
		}

		expect(
			shouldRedirectToOnboarding({
				method: 'POST',
				pathname: '/',
				hasUser: true,
				username: null,
			}),
		).toBe(false);
	});
});
