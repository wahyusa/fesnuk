import { expect, test } from '@playwright/test';

test.describe('Public pages & Midtrans compliance', () => {
	test('homepage renders navigation, legal links, and zero runtime errors', async ({ page }) => {
		const pageErrors: string[] = [];
		page.on('pageerror', (err) => pageErrors.push(err.message));

		const response = await page.goto('/');
		expect(response?.status()).toBe(200);
		await expect(page.getByRole('heading', { level: 1, name: 'fesnuk' })).toBeVisible();

		for (const href of ['/courses', '/login', '/register', '/terms', '/contact']) {
			await expect(page.locator(`a[href="${href}"]`).first()).toBeVisible();
		}
		expect(pageErrors).toEqual([]);
	});

	test('course catalog navigates to published course with IDR pricing and redacted videoRef', async ({
		page,
	}) => {
		await page.goto('/courses');
		const courseLink = page.locator('a[href="/courses/astro-cloudflare-from-zero"]').first();
		await expect(courseLink).toBeVisible();
		await courseLink.click();

		await expect(page).toHaveURL(/\/courses\/astro-cloudflare-from-zero$/);
		await expect(page.locator('body')).toContainText('Rp24.404');
		await expect(page.locator('h2', { hasText: 'Syllabus' })).toBeVisible();
		await expect(page.locator('a[href="/terms"]').first()).toBeVisible();
		await expect(page.locator('a[href="/contact"]').first()).toBeVisible();
		await expect(page.locator('body')).not.toContainText('Stream reference:');
	});

	test('terms, refund policy, and contact pages are publicly accessible', async ({ page }) => {
		const termsRes = await page.goto('/terms');
		expect(termsRes?.status()).toBe(200);
		await expect(page.locator('#refund-policy')).toBeVisible();
		await expect(page.locator('body')).toContainText('Effect of a Refund');

		const contactRes = await page.goto('/contact');
		expect(contactRes?.status()).toBe(200);
		await expect(page.locator('body')).toContainText('support@fesn.uk');
	});

	test('unknown course and unknown certificate return 404', async ({ page }) => {
		const courseRes = await page.goto('/courses/does-not-exist');
		expect(courseRes?.status()).toBe(404);
		await expect(page.getByRole('heading', { level: 1, name: 'Course not found' })).toBeVisible();

		const certRes = await page.goto('/cert/FSK-0000-0000');
		expect(certRes?.status()).toBe(404);
	});
});
