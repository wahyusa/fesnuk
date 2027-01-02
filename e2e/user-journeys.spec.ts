import { expect, test } from '@playwright/test';
import {
	cleanupE2eUser,
	getE2eMidtransEnv,
	seedE2eUser,
	seedPendingCourseOrder,
	setCertificateVersion,
	signInWithPassword,
	signMidtransWebhook,
} from './helpers/e2e-fixtures';

test.describe.configure({ mode: 'serial' });

const COURSE_SLUG = 'astro-cloudflare-from-zero';
const COURSE_AMOUNT_IDR = 24_404;

function uniqueSuffix(): string {
	return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

test.describe('Authenticated user journeys', () => {
	test('onboarding @username claim, public profile, sign out, @username login & /settings', async ({
		page,
	}) => {
		const pageErrors: string[] = [];
		page.on('pageerror', (err) => pageErrors.push(err.message));

		const suffix = uniqueSuffix();
		const handle = `e2e_${suffix}`;
		const password = `Pass_${suffix}_!23`;
		const user = await seedE2eUser({
			name: `E2E Learner ${suffix}`,
			email: `e2e-${suffix}@example.com`,
			password,
			username: null,
		});

		try {
			// Sign in with email + password -> middleware forces /onboarding
			await signInWithPassword(page, { identifier: user.email, password });
			await expect(page).toHaveURL(/\/onboarding$/);

			// Reserved username is rejected client-side
			await page.locator('#username-input').fill('admin');
			await page.locator('#claim-btn').click();
			await expect(page.locator('#username-error')).toBeVisible();
			await expect(page.locator('#username-error')).toContainText(/reserved/i);

			// Claim unique @username -> redirects to public profile
			await page.locator('#username-input').fill(handle);
			await page.locator('#claim-btn').click();
			await page.waitForURL(new RegExp(`/@${handle}$`), { timeout: 15_000 });
			await expect(page.locator('body')).toContainText(user.name);
			await expect(page.locator('body')).toContainText(`@${handle}`);
			await expect(page.locator('body')).toContainText(`User #${user.userNumber}`);

			// Homepage shows signed-in state; sign out returns to anonymous view
			await page.goto('/');
			await expect(page.locator('#sign-out-btn')).toBeVisible();
			await page.locator('#sign-out-btn').click();
			await expect(page.locator('a[href="/login"]').first()).toBeVisible();
			await expect(page.locator('#sign-out-btn')).toHaveCount(0);

			// Sign back in using @username + password
			await signInWithPassword(page, { identifier: `@${handle}`, password });
			await expect(page).toHaveURL(/\/$/);
			await expect(page.locator('#sign-out-btn')).toBeVisible();

			// Settings page renders cleanly for authenticated user
			const settingsRes = await page.goto('/settings');
			expect(settingsRes?.status()).toBe(200);
			await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
			expect(pageErrors).toEqual([]);
		} finally {
			await cleanupE2eUser(user.id);
		}
	});

	test('full course lifecycle: QRIS buy, settlement webhook, mark lessons done, certificate, patch & refund', async ({
		page,
		request,
	}) => {
		const pageErrors: string[] = [];
		page.on('pageerror', (err) => pageErrors.push(err.message));

		const midtransEnv = getE2eMidtransEnv();
		expect(
			midtransEnv.serverKey,
			'MIDTRANS_SERVER_KEY must be configured (not placeholder) to run signed webhook E2E.',
		).not.toBeNull();
		const serverKey = midtransEnv.serverKey!;

		const suffix = uniqueSuffix();
		const handle = `e2e_buy_${suffix}`;
		const password = `Pass_${suffix}_!23`;
		const isSandboxOrder = !midtransEnv.isProduction;
		const orderId = `${isSandboxOrder ? 'TEST-' : ''}E2E-ORD-${suffix.toUpperCase()}`;

		const user = await seedE2eUser({
			name: `E2E Buyer ${suffix}`,
			email: `e2e-buy-${suffix}@example.com`,
			password,
			username: handle,
			displayUsername: handle,
			role: isSandboxOrder ? 'admin' : 'user',
		});

		try {
			await signInWithPassword(page, { identifier: user.email, password });
			await seedPendingCourseOrder({
				orderId,
				userId: user.id,
				courseSlug: COURSE_SLUG,
				amountIdr: COURSE_AMOUNT_IDR,
			});

			// 1. Course shows active in-page QRIS panel with order ID and IDR amount
			await page.goto(`/courses/${COURSE_SLUG}`);
			const qrisPanel = page.locator('#active-qris-panel');
			await expect(qrisPanel).toBeVisible();
			await expect(qrisPanel).toContainText(orderId);
			await expect(qrisPanel).toContainText('Rp24.404');

			await qrisPanel.locator('summary').click();
			await expect(qrisPanel).toContainText('000201010212-E2E-QRIS');

			// 2. Signed Midtrans settlement webhook unlocks enrollment
			const grossAmount = `${COURSE_AMOUNT_IDR}.00`;
			const settleRes = await request.post('/api/webhooks/midtrans', {
				headers: { 'Content-Type': 'application/json' },
				data: {
					order_id: orderId,
					status_code: '200',
					gross_amount: grossAmount,
					transaction_id: `e2e-tx-${orderId}`,
					payment_type: 'qris',
					transaction_status: 'settlement',
					fraud_status: 'accept',
					signature_key: signMidtransWebhook({
						orderId,
						statusCode: '200',
						grossAmount,
						serverKey,
					}),
				},
			});
			expect(settleRes.status()).toBe(200);
			const settleBody = (await settleRes.json()) as {
				ok?: boolean;
				status?: string;
				settledNow?: boolean;
			};
			expect(settleBody).toMatchObject({
				ok: true,
				status: 'paid',
				settledNow: true,
			});

			await page.reload();
			await expect(page.locator('body')).toContainText('Enrolled (purchased)');
			await expect(page.locator('#active-qris-panel')).toHaveCount(0);
			await expect(page.locator('.lesson-progress-checkbox')).toHaveCount(6);

			if (!isSandboxOrder) {
				await page.goto(`/@${handle}`);
				await expect(page.locator('body')).toContainText('69 Club Backer');
				await page.goto(`/courses/${COURSE_SLUG}`);
			}

			// 3. Mark all 6 lessons complete one by one
			for (let i = 1; i <= 6; i++) {
				await Promise.all([
					page.waitForResponse(
						(res) =>
							res.url().includes(`/api/courses/${COURSE_SLUG}/progress`) &&
							res.status() === 200,
					),
					page.locator('.lesson-progress-checkbox:not(:checked)').first().click(),
				]);
				await expect(page.locator('.lesson-progress-checkbox:checked')).toHaveCount(i);
			}

			// 4. Verify graduation & lifetime certificate issued
			await expect(page.locator('body')).toContainText('Graduated');
			await expect(page.locator('body')).toContainText('6 / 6');
			const certLink = page.locator('a[href^="/cert/FSK-"]').first();
			await expect(certLink).toBeVisible();
			const certHref = await certLink.getAttribute('href');
			expect(certHref).toMatch(/^\/cert\/FSK-/);

			await certLink.click();
			await expect(page).toHaveURL(new RegExp(`${certHref}$`));
			await expect(page.locator('body')).toContainText('Certificate of Completion');
			await expect(page.locator('body')).toContainText(user.name);
			await expect(page.locator('body')).toContainText(`@${handle}`);
			await expect(page.locator('body')).toContainText('Valid for life');
			await expect(page.locator('body')).toContainText('v1 (Latest)');

			// 5. Simulate curriculum update (cert on v0, course on v1) and patch certificate
			await setCertificateVersion({
				userId: user.id,
				courseSlug: COURSE_SLUG,
				certifiedVersion: 0,
			});

			await page.goto(certHref!);
			await expect(page.locator('body')).toContainText('Curriculum update note');

			await page.goto(`/courses/${COURSE_SLUG}`);
			const patchBtn = page.locator('#patch-cert-btn');
			await expect(patchBtn).toBeVisible();
			await Promise.all([
				page.waitForResponse(
					(res) =>
						res.url().includes(`/api/courses/${COURSE_SLUG}/certificate/patch`) &&
						res.status() === 200,
				),
				patchBtn.click(),
			]);
			await expect(page.locator('body')).toContainText('v1 (patched)');
			await expect(page.locator('#patch-cert-btn')).toHaveCount(0);

			await page.goto(certHref!);
			await expect(page.locator('body')).toContainText('v1 (Latest)');
			await expect(page.locator('body')).toContainText('Last patched on');

			// 6. Signed Midtrans refund webhook revokes enrollment, certificate, and backer badge
			const refundRes = await request.post('/api/webhooks/midtrans', {
				headers: { 'Content-Type': 'application/json' },
				data: {
					order_id: orderId,
					status_code: '200',
					gross_amount: grossAmount,
					transaction_id: `e2e-tx-${orderId}`,
					payment_type: 'qris',
					transaction_status: 'refund',
					signature_key: signMidtransWebhook({
						orderId,
						statusCode: '200',
						grossAmount,
						serverKey,
					}),
				},
			});
			expect(refundRes.status()).toBe(200);
			const refundBody = (await refundRes.json()) as {
				ok?: boolean;
				status?: string;
			};
			expect(refundBody).toMatchObject({ ok: true, status: 'refunded' });

			await page.goto(`/courses/${COURSE_SLUG}`);
			await expect(page.locator('body')).not.toContainText('Enrolled (purchased)');
			await expect(page.locator('.lesson-progress-checkbox')).toHaveCount(0);

			const revokedCertRes = await page.goto(certHref!);
			expect(revokedCertRes?.status()).toBe(404);
			await expect(page.locator('body')).toContainText('Certificate not found');

			if (!isSandboxOrder) {
				await page.goto(`/@${handle}`);
				await expect(page.locator('body')).not.toContainText('69 Club Backer');
			}

			expect(pageErrors).toEqual([]);
		} finally {
			await cleanupE2eUser(user.id);
		}
	});

	test('/settings mutations: handle collision, handle update, password change & account deletion', async ({
		page,
	}) => {
		const pageErrors: string[] = [];
		page.on('pageerror', (err) => pageErrors.push(err.message));

		const suffix = uniqueSuffix();
		const takenHandle = `e2e_taken_${suffix}`;
		const initialHandle = `e2e_set_${suffix}`;
		const newHandle = `e2e_new_${suffix}`;
		const oldPassword = `OldPass_${suffix}_!23`;
		const newPassword = `NewPass_${suffix}_!99`;

		const otherUser = await seedE2eUser({
			name: `Other ${suffix}`,
			email: `e2e-other-${suffix}@example.com`,
			password: oldPassword,
			username: takenHandle,
			displayUsername: takenHandle,
		});
		const user = await seedE2eUser({
			name: `Settings ${suffix}`,
			email: `e2e-settings-${suffix}@example.com`,
			password: oldPassword,
			username: initialHandle,
			displayUsername: initialHandle,
		});

		try {
			await signInWithPassword(page, { identifier: user.email, password: oldPassword });
			await page.goto('/settings');

			// 1. Handle collision error
			await page.locator('#username-input').fill(takenHandle);
			await page.locator('#save-handle-btn').click();
			await expect(page.locator('#handle-status')).toBeVisible();
			await expect(page.locator('#handle-status')).toContainText(/already taken/i);

			// 2. Successful handle update reloads page and serves new /@username profile
			await page.locator('#username-input').fill(newHandle);
			await Promise.all([
				page.waitForLoadState('load'),
				page.locator('#save-handle-btn').click(),
			]);
			await expect(page.locator('#handle-form')).toHaveAttribute(
				'data-current-username',
				newHandle,
			);
			const profileRes = await page.goto(`/@${newHandle}`);
			expect(profileRes?.status()).toBe(200);
			await expect(page.locator('body')).toContainText(`@${newHandle}`);

			// 3. Wrong current password fails; correct password updates and works on re-login
			await page.goto('/settings');
			await page.locator('#current-password-input').fill('WrongPassword999!');
			await page.locator('#change-new-password-input').fill(newPassword);
			await page.locator('#change-password-btn').click();
			await expect(page.locator('#password-status')).toBeVisible();
			await expect(page.locator('#password-status')).not.toContainText('Password updated.');

			await page.locator('#current-password-input').fill(oldPassword);
			await page.locator('#change-new-password-input').fill(newPassword);
			await page.locator('#change-password-btn').click();
			await expect(page.locator('#password-status')).toContainText('Password updated.');

			await page.goto('/');
			await page.locator('#sign-out-btn').click();
			await expect(page.locator('#sign-out-btn')).toHaveCount(0);

			await signInWithPassword(page, { identifier: `@${newHandle}`, password: newPassword });
			await expect(page).toHaveURL(/\/$/);
			await expect(page.locator('#sign-out-btn')).toBeVisible();

			// 4. Account deletion modal rejects wrong confirmation handle, then deletes account
			await page.goto('/settings');
			await page.locator('#open-delete-dialog-btn').click();
			const dialog = page.locator('#delete-account-dialog');
			await expect(dialog).toBeVisible();

			await page.locator('#delete-confirm-input').fill('wrong-handle');
			await page.locator('#delete-password-input').fill(newPassword);
			await page.locator('#confirm-delete-btn').click();
			await expect(page.locator('#delete-dialog-status')).toBeVisible();
			await expect(page.locator('#delete-dialog-status')).toContainText(newHandle);

			await page.locator('#delete-confirm-input').fill(newHandle);
			await page.locator('#delete-password-input').fill(newPassword);
			await page.locator('#confirm-delete-btn').click();
			await page.waitForURL(/\/$/, { timeout: 15_000 });
			await expect(page.locator('#sign-out-btn')).toHaveCount(0);

			const deletedProfileRes = await page.goto(`/@${newHandle}`);
			expect(deletedProfileRes?.status()).toBe(404);
			expect(pageErrors).toEqual([]);
		} finally {
			await cleanupE2eUser(otherUser.id);
			await cleanupE2eUser(user.id);
		}
	});

	test('checkout terms guard, mocked 500 progress recovery & lifetime certificate survives uncheck', async ({
		page,
		request,
	}) => {
		const pageErrors: string[] = [];
		page.on('pageerror', (err) => pageErrors.push(err.message));

		const midtransEnv = getE2eMidtransEnv();
		expect(
			midtransEnv.serverKey,
			'MIDTRANS_SERVER_KEY must be configured (not placeholder) to run signed webhook E2E.',
		).not.toBeNull();
		const serverKey = midtransEnv.serverKey!;

		const suffix = uniqueSuffix();
		const handle = `e2e_edge_${suffix}`;
		const password = `Pass_${suffix}_!23`;
		const isSandboxOrder = !midtransEnv.isProduction;
		const orderId = `${isSandboxOrder ? 'TEST-' : ''}E2E-EDGE-${suffix.toUpperCase()}`;

		const user = await seedE2eUser({
			name: `E2E Edge ${suffix}`,
			email: `e2e-edge-${suffix}@example.com`,
			password,
			username: handle,
			displayUsername: handle,
			role: isSandboxOrder ? 'admin' : 'user',
		});

		try {
			await signInWithPassword(page, { identifier: user.email, password });
			await page.goto(`/courses/${COURSE_SLUG}`);

			// 1. Submitting checkout without accepting Terms & Refund Policy shows inline error
			await page.locator('#pay-qris-btn').click();
			await expect(page.locator('#terms-error')).toBeVisible();
			await expect(page.locator('#terms-error')).toContainText(/Terms & Conditions/i);

			// 2. Seed and settle an order so user can interact with lesson progress
			await seedPendingCourseOrder({
				orderId,
				userId: user.id,
				courseSlug: COURSE_SLUG,
				amountIdr: COURSE_AMOUNT_IDR,
			});
			const grossAmount = `${COURSE_AMOUNT_IDR}.00`;
			const settleRes = await request.post('/api/webhooks/midtrans', {
				headers: { 'Content-Type': 'application/json' },
				data: {
					order_id: orderId,
					status_code: '200',
					gross_amount: grossAmount,
					transaction_id: `e2e-tx-${orderId}`,
					payment_type: 'qris',
					transaction_status: 'settlement',
					fraud_status: 'accept',
					signature_key: signMidtransWebhook({
						orderId,
						statusCode: '200',
						grossAmount,
						serverKey,
					}),
				},
			});
			expect(settleRes.status()).toBe(200);

			await page.reload();
			await expect(page.locator('.lesson-progress-checkbox')).toHaveCount(6);

			// 3. Simulate HTTP 500 on lesson progress update -> UI reverts checkbox & shows error
			const progressPattern = `**/api/courses/${COURSE_SLUG}/progress`;
			await page.route(progressPattern, async (route) => {
				await route.fulfill({
					status: 500,
					contentType: 'application/json',
					body: JSON.stringify({
						code: 'SIMULATED_500',
						message: 'Simulated server failure',
					}),
				});
			});

			const firstCheckbox = page.locator('.lesson-progress-checkbox').first();
			await firstCheckbox.click();
			await expect(page.locator('#course-action-error')).toBeVisible();
			await expect(page.locator('#course-action-error')).toContainText(
				'Simulated server failure',
			);
			await expect(firstCheckbox).not.toBeChecked();
			await expect(firstCheckbox).not.toBeDisabled();

			await page.unroute(progressPattern);

			// 4. Complete all 6 lessons -> certificate issued -> uncheck 1 -> certificate stays valid
			for (let i = 1; i <= 6; i++) {
				await Promise.all([
					page.waitForResponse(
						(res) =>
							res.url().includes(`/api/courses/${COURSE_SLUG}/progress`) &&
							res.status() === 200,
					),
					page.locator('.lesson-progress-checkbox:not(:checked)').first().click(),
				]);
				await expect(page.locator('.lesson-progress-checkbox:checked')).toHaveCount(i);
			}

			const certLink = page.locator('a[href^="/cert/FSK-"]').first();
			await expect(certLink).toBeVisible();
			const certHref = await certLink.getAttribute('href');

			await Promise.all([
				page.waitForResponse(
					(res) =>
						res.url().includes(`/api/courses/${COURSE_SLUG}/progress`) &&
						res.status() === 200,
				),
				page.locator('.lesson-progress-checkbox:checked').first().click(),
			]);
			await expect(page.locator('.lesson-progress-checkbox:checked')).toHaveCount(5);
			await expect(page.locator(`a[href="${certHref}"]`)).toBeVisible();

			const certRes = await page.goto(certHref!);
			expect(certRes?.status()).toBe(200);
			await expect(page.locator('body')).toContainText('Valid for life');
			expect(pageErrors).toEqual([]);
		} finally {
			await cleanupE2eUser(user.id);
		}
	});
});
