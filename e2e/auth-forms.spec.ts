import { expect, test } from '@playwright/test';

test.describe('Auth pages & client-side form validation', () => {
	test('/register enforces GitHub-only registration', async ({ page }) => {
		const pageErrors: string[] = [];
		page.on('pageerror', (err) => pageErrors.push(err.message));

		const res = await page.goto('/register');
		expect(res?.status()).toBe(200);
		await expect(page.getByRole('button', { name: 'Register with GitHub' })).toBeVisible();
		await expect(page.locator('input[type="password"]')).toHaveCount(0);
		await expect(page.getByRole('button', { name: /google/i })).toHaveCount(0);
		expect(pageErrors).toEqual([]);
	});

	test('/login renders social & password options and validates empty submit', async ({ page }) => {
		const pageErrors: string[] = [];
		page.on('pageerror', (err) => pageErrors.push(err.message));

		const res = await page.goto('/login');
		expect(res?.status()).toBe(200);
		await expect(page.getByRole('button', { name: 'Sign in with GitHub' })).toBeVisible();
		await expect(page.getByRole('button', { name: /google/i })).toBeVisible();

		await page.locator('#email-signin-btn').click();
		await expect(page.locator('#login-status')).toBeVisible();
		await expect(page.locator('#login-status')).toContainText(
			'Enter both your email (or @username) and password.',
		);
		expect(pageErrors).toEqual([]);
	});

	test('/reset-password validates empty email submission without runtime errors', async ({
		page,
	}) => {
		const pageErrors: string[] = [];
		page.on('pageerror', (err) => pageErrors.push(err.message));

		const res = await page.goto('/reset-password');
		expect(res?.status()).toBe(200);

		await page.locator('#request-reset-btn').click();
		await expect(page.locator('#reset-status')).toBeVisible();
		await expect(page.locator('#reset-status')).toContainText(
			'Please enter a valid email address.',
		);
		expect(pageErrors).toEqual([]);
	});
});
