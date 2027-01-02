import { expect, test } from '@playwright/test';

const FOREIGN_ORIGIN = 'https://evil.example';
const LOCAL_ORIGIN = 'http://localhost:4321';

test.describe('Security headers, redirects, XSS & CSRF guards', () => {
	test('sets defensive HTTP security headers on HTML responses', async ({ request }) => {
		const res = await request.get('/');
		expect(res.status()).toBe(200);
		const headers = res.headers();

		expect(headers['x-content-type-options']).toBe('nosniff');
		expect(headers['x-frame-options']).toBe('DENY');
		expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
		expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
		expect(headers['permissions-policy']).toBeTruthy();
	});

	test('canonicalizes percent-encoded /%40username with 301 redirect', async ({ request }) => {
		const res = await request.get('/%40wahyusa', { maxRedirects: 0 });
		expect(res.status()).toBe(301);
		expect(res.headers()['location']).toMatch(/\/@wahyusa$/);
	});

	test('escapes reflected query error parameter on /login without executing script', async ({
		page,
	}) => {
		const payload = '<script>window.__xss=1</script>';
		await page.goto(`/login?error=${encodeURIComponent(payload)}`);

		const alert = page.getByRole('alert');
		await expect(alert).toBeVisible();
		await expect(alert).toContainText(payload);

		const executed = await page.evaluate(
			() => (window as unknown as { __xss?: number }).__xss,
		);
		expect(executed).toBeUndefined();
	});

	test('returns 404 for unknown /@username profile', async ({ page }) => {
		const res = await page.goto('/@definitely-no-such-user-9999');
		expect(res?.status()).toBe(404);
	});

	test('redirects signed-out visitors away from /settings and /onboarding to /login', async ({
		page,
	}) => {
		for (const protectedPath of ['/settings', '/onboarding']) {
			await page.goto(protectedPath);
			await expect(page).toHaveURL(/\/login$/);
		}
	});

	test('blocks cross-origin POST requests across all state-changing API routes', async ({
		request,
	}) => {
		const routes = [
			'/api/courses/astro-cloudflare-from-zero/checkout',
			'/api/courses/astro-cloudflare-from-zero/enroll',
			'/api/courses/astro-cloudflare-from-zero/progress',
			'/api/courses/astro-cloudflare-from-zero/certificate/patch',
			'/api/orders/FAKE-ORDER/check',
			'/api/account/set-password',
		];

		for (const route of routes) {
			const res = await request.post(route, {
				headers: { Origin: FOREIGN_ORIGIN, 'Content-Type': 'application/json' },
				data: {},
			});
			expect(res.status(), `Expected 403 for foreign origin on ${route}`).toBe(403);
		}
	});

	test('rejects unauthenticated same-origin POST to checkout and enroll with 401', async ({
		request,
	}) => {
		for (const route of [
			'/api/courses/astro-cloudflare-from-zero/checkout',
			'/api/courses/astro-cloudflare-from-zero/enroll',
		]) {
			const res = await request.post(route, {
				headers: { Origin: LOCAL_ORIGIN, 'Content-Type': 'application/json' },
				data: { acceptedTerms: true },
			});
			expect(res.status(), `Expected 401 for anonymous POST on ${route}`).toBe(401);
		}
	});

	test('rejects malformed JSON and forged signatures on Midtrans webhook', async ({
		request,
	}) => {
		const badJsonRes = await request.post('/api/webhooks/midtrans', {
			headers: { 'Content-Type': 'application/json' },
			data: '{not-json',
		});
		expect(badJsonRes.status()).toBe(400);

		const forgedRes = await request.post('/api/webhooks/midtrans', {
			headers: { 'Content-Type': 'application/json' },
			data: {
				order_id: 'TEST-FORGED-ORDER',
				status_code: '200',
				gross_amount: '24404.00',
				transaction_status: 'settlement',
				signature_key: 'deadbeef',
			},
		});
		// 401 when MIDTRANS_SERVER_KEY is configured, 503 when left as placeholder (e.g. CI).
		expect([401, 503]).toContain(forgedRes.status());
	});
});
