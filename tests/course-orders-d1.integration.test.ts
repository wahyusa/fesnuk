import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, schema } from '../src/db/index';
import { createAuth } from '../src/lib/auth';
import { listUserBadges } from '../src/lib/badge-awards';
import {
	applyVerifiedPaymentEvent,
	createOrReuseCourseQrisOrder,
	getActivePendingCourseOrder,
	reconcileUserCourseOrderStatus,
} from '../src/lib/course-orders';
import { enrollInUnlockedCourse } from '../src/lib/course-progress';
import {
	getAllCoursesCatalogCounts,
	getCourseDetailStats,
} from '../src/lib/course-stats';
import type { CourseFrontmatter } from '../src/lib/courses';
import {
	computeMidtransSignature,
	MidtransQrisGateway,
} from '../src/lib/payments/midtrans';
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
		MIDTRANS_CLIENT_KEY: 'SB-Mid-client-integrationClient',
		MIDTRANS_SERVER_KEY: 'SB-Mid-server-integrationSecret',
		MIDTRANS_IS_PRODUCTION: 'false',
	} as Env;
}

const sampleCourse: Pick<
	CourseFrontmatter,
	'title' | 'pricing' | 'publishedAt'
> = {
	title: 'Astro + Cloudflare Workers From Zero (1-Hour Crash Course)',
	publishedAt: new Date('2027-01-01T00:00:00.000Z'),
	pricing: {
		amountIdr: 24_404,
		unlockSalesTarget: 2,
		freeAfterDays: 90,
	},
};

describe('Course QRIS orders, Midtrans webhook settlement & 69 Club Backer badge D1 integration', () => {
	let harness: MemoryD1Harness;

	beforeEach(async () => {
		harness = await createMigratedMemoryD1();
	});

	afterEach(() => {
		harness.close();
	});

	it('reuses active pending QRIS orders, settles verified Midtrans webhooks, grants enrollment + 69 Club Backer badge, and resists out-of-order replays', async () => {
		const serverKey = 'SB-Mid-server-integrationSecret';
		const auth = createAuth(buildRuntimeEnv(harness.d1));
		const ctx = await auth.$context;
		const db = createDb(harness.d1);

		const buyer1 = await ctx.internalAdapter.createUser({
			name: 'Buyer One',
			email: 'buyer1@example.com',
			emailVerified: true,
		}, { method: 'email-password' });
		const buyer2 = await ctx.internalAdapter.createUser({
			name: 'Buyer Two',
			email: 'buyer2@example.com',
			emailVerified: true,
		}, { method: 'email-password' });
		const freeLearner = await ctx.internalAdapter.createUser({
			name: 'Free Learner',
			email: 'free@example.com',
			emailVerified: true,
		}, { method: 'email-password' });

		let midtransChargeCalls = 0;
		const gateway = new MidtransQrisGateway({
			serverKey,
			isProduction: true,
			fetchImpl: async (input, init) => {
				const url = String(input);
				if (url.endsWith('/v2/charge')) {
					midtransChargeCalls += 1;
					const reqBody = JSON.parse(String(init?.body)) as {
						transaction_details: { order_id: string; gross_amount: number };
					};
					return new Response(
						JSON.stringify({
							status_code: '201',
							transaction_id: `mid-tx-${midtransChargeCalls}`,
							order_id: reqBody.transaction_details.order_id,
							gross_amount: `${reqBody.transaction_details.gross_amount}.00`,
							payment_type: 'qris',
							transaction_status: 'pending',
							qr_string: `000201010212-QR-${midtransChargeCalls}`,
							expiry_time: '2027-01-02 12:15:00',
							actions: [
								{
									name: 'generate-qr-code',
									method: 'GET',
									url: `https://api.sandbox.midtrans.com/v2/qris/mid-tx-${midtransChargeCalls}/qr-code`,
								},
							],
						}),
						{ status: 201, headers: { 'Content-Type': 'application/json' } },
					);
				}

				// Status lookup endpoint for buyer2
				const orderIdMatch = /\/v2\/([^/]+)\/status$/.exec(url);
				return new Response(
					JSON.stringify({
						status_code: '200',
						transaction_id: 'mid-tx-2',
						order_id: decodeURIComponent(orderIdMatch?.[1] ?? ''),
						gross_amount: '24404.00',
						payment_type: 'qris',
						transaction_status: 'settlement',
						fraud_status: 'accept',
						settlement_time: '2027-01-02 12:05:00',
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } },
				);
			},
		});

		const t0 = new Date('2027-01-02T05:00:00.000Z');

		// 1. First checkout creates a pending Rp24.404 QRIS order
		const firstCheckout = await createOrReuseCourseQrisOrder(db, {
			userId: buyer1.id,
			userName: buyer1.name,
			userEmail: buyer1.email,
			courseSlug: 'astro-cloudflare-from-zero',
			course: sampleCourse,
			gateway,
			now: t0,
		});
		expect(firstCheckout.created).toBe(true);
		expect(firstCheckout.order.id.startsWith('FSK-ORD-')).toBe(true);
		expect(firstCheckout.order.amountIdr).toBe(24_404);
		expect(firstCheckout.order.status).toBe('pending');
		expect(midtransChargeCalls).toBe(1);

		// 2. Refreshing/re-clicking checkout while QRIS is still valid reuses the same pending order
		const secondCheckout = await createOrReuseCourseQrisOrder(db, {
			userId: buyer1.id,
			userName: buyer1.name,
			userEmail: buyer1.email,
			courseSlug: 'astro-cloudflare-from-zero',
			course: sampleCourse,
			gateway,
			now: new Date('2027-01-02T05:02:00.000Z'),
		});
		expect(secondCheckout.created).toBe(false);
		expect(secondCheckout.order.id).toBe(firstCheckout.order.id);
		expect(midtransChargeCalls).toBe(1);

		// 3. Midtrans sends signed `settlement` webhook for buyer1
		const sig1 = await computeMidtransSignature({
			orderId: firstCheckout.order.id,
			statusCode: '200',
			grossAmount: '24404.00',
			serverKey,
		});
		const verifiedWebhook = await gateway.verifyAndParseWebhook({
			transaction_id: 'mid-tx-1',
			order_id: firstCheckout.order.id,
			status_code: '200',
			gross_amount: '24404.00',
			payment_type: 'qris',
			transaction_status: 'settlement',
			fraud_status: 'accept',
			settlement_time: '2027-01-02 12:03:00',
			signature_key: sig1,
		});
		const settled1 = await applyVerifiedPaymentEvent(db, {
			event: verifiedWebhook,
			now: new Date('2027-01-02T05:03:05.000Z'),
		});
		expect(settled1.settledNow).toBe(true);
		expect(settled1.order.status).toBe('paid');

		// Buyer1 now has purchased enrollment + "69 Club Backer" badge
		const buyer1Badges = await listUserBadges(db, buyer1.id);
		expect(buyer1Badges.map((b) => b.slug)).toContain('course_backer');

		const statsAfterFirstSale = await getCourseDetailStats(db, {
			courseSlug: 'astro-cloudflare-from-zero',
			viewerUserId: buyer1.id,
		});
		expect(statsAfterFirstSale.paidSalesCount).toBe(1);
		expect(statsAfterFirstSale.viewerEnrollment?.source).toBe('purchased');

		// Out-of-order `expire` event or duplicate `settlement` replay never downgrades a paid order
		const expireReplay = await applyVerifiedPaymentEvent(db, {
			event: {
				...verifiedWebhook,
				status: 'expired',
				paidAt: null,
			},
		});
		expect(expireReplay.order.status).toBe('paid');
		expect(expireReplay.settledNow).toBe(false);

		// 4. Buyer2 creates second QRIS order and settles via status-check reconciliation
		const buyer2Order = await createOrReuseCourseQrisOrder(db, {
			userId: buyer2.id,
			userName: buyer2.name,
			userEmail: buyer2.email,
			courseSlug: 'astro-cloudflare-from-zero',
			course: sampleCourse,
			gateway,
			now: new Date('2027-01-02T05:04:00.000Z'),
		});
		expect(buyer2Order.created).toBe(true);

		// Another user cannot probe buyer2's order ID
		await expect(
			reconcileUserCourseOrderStatus(db, {
				orderId: buyer2Order.order.id,
				userId: freeLearner.id,
				gateway,
			}),
		).rejects.toMatchObject({ statusCode: 404, code: 'ORDER_NOT_FOUND' });

		const reconciled2 = await reconcileUserCourseOrderStatus(db, {
			orderId: buyer2Order.order.id,
			userId: buyer2.id,
			gateway,
		});
		expect(reconciled2.settledNow).toBe(true);
		expect(reconciled2.order.status).toBe('paid');

		// 5. With 2/2 paid sales reached, the course is now unlocked free for everyone!
		await expect(
			createOrReuseCourseQrisOrder(db, {
				userId: freeLearner.id,
				userName: freeLearner.name,
				userEmail: freeLearner.email,
				courseSlug: 'astro-cloudflare-from-zero',
				course: sampleCourse,
				gateway,
				now: new Date('2027-01-02T05:06:00.000Z'),
			}),
		).rejects.toMatchObject({
			statusCode: 409,
			code: 'COURSE_UNLOCKED_FREE',
		});

		const freeEnroll = await enrollInUnlockedCourse(db, {
			userId: freeLearner.id,
			courseSlug: 'astro-cloudflare-from-zero',
			course: sampleCourse,
			now: new Date('2027-01-02T05:06:00.000Z'),
		});
		expect(freeEnroll.enrollment.source).toBe('community_unlocked');
	});

	it('rejects settlement events whose gross_amount does not match the stored IDR order amount', async () => {
		const auth = createAuth(buildRuntimeEnv(harness.d1));
		const ctx = await auth.$context;
		const db = createDb(harness.d1);

		const buyer = await ctx.internalAdapter.createUser({
			name: 'Buyer',
			email: 'buyer@example.com',
			emailVerified: true,
		}, { method: 'email-password' });

		const gateway = new MidtransQrisGateway({
			serverKey: 'SB-Mid-server-integrationSecret',
			isProduction: true,
			fetchImpl: async (_input, init) => {
				const reqBody = JSON.parse(String(init?.body)) as {
					transaction_details: { order_id: string };
				};
				return new Response(
					JSON.stringify({
						status_code: '201',
						transaction_id: 'mid-tx-99',
						order_id: reqBody.transaction_details.order_id,
						gross_amount: '24404.00',
						payment_type: 'qris',
						transaction_status: 'pending',
						qr_string: '000201010212-QR-99',
						expiry_time: '2027-01-02 15:00:00',
					}),
					{ status: 201, headers: { 'Content-Type': 'application/json' } },
				);
			},
		});

		const { order } = await createOrReuseCourseQrisOrder(db, {
			userId: buyer.id,
			userName: buyer.name,
			userEmail: buyer.email,
			courseSlug: 'astro-cloudflare-from-zero',
			course: sampleCourse,
			gateway,
			now: new Date('2027-01-02T07:00:00.000Z'),
		});

		await expect(
			applyVerifiedPaymentEvent(db, {
				event: {
					provider: 'midtrans',
					orderId: order.id,
					providerRef: 'mid-tx-99',
					grossAmountIdr: 1_000,
					status: 'paid',
					paidAt: new Date('2027-01-02T07:01:00.000Z'),
				},
			}),
		).rejects.toMatchObject({
			statusCode: 400,
			code: 'AMOUNT_MISMATCH',
		});
	});

	it('gates Midtrans Sandbox checkout to admins, prefixes order IDs with TEST-, excludes TEST- from public sales/unlock/badges, and isolates pending orders across modes', async () => {
		const serverKey = 'SB-Mid-server-integrationSecret';
		const auth = createAuth(buildRuntimeEnv(harness.d1));
		const ctx = await auth.$context;
		const db = createDb(harness.d1);

		const adminUser = await ctx.internalAdapter.createUser({
			name: 'Admin Tester',
			email: 'admin@example.com',
			emailVerified: true,
		}, { method: 'email-password' });
		const regularMember = await ctx.internalAdapter.createUser({
			name: 'Regular Member',
			email: 'member@example.com',
			emailVerified: true,
		}, { method: 'email-password' });

		const sandboxGateway = new MidtransQrisGateway({
			serverKey,
			isProduction: false,
			fetchImpl: async (_input, init) => {
				const reqBody = JSON.parse(String(init?.body)) as {
					transaction_details: { order_id: string };
				};
				return new Response(
					JSON.stringify({
						status_code: '201',
						transaction_id: 'mid-tx-sb-1',
						order_id: reqBody.transaction_details.order_id,
						gross_amount: '24404.00',
						payment_type: 'qris',
						transaction_status: 'pending',
						qr_string: '000201010212-QR-SANDBOX',
						expiry_time: '2027-01-02 15:00:00',
					}),
					{ status: 201, headers: { 'Content-Type': 'application/json' } },
				);
			},
		});
		expect(sandboxGateway.isSandbox).toBe(true);

		// 1. Non-admin cannot create Sandbox QRIS order
		await expect(
			createOrReuseCourseQrisOrder(db, {
				userId: regularMember.id,
				userName: regularMember.name,
				userEmail: regularMember.email,
				courseSlug: 'astro-cloudflare-from-zero',
				course: sampleCourse,
				gateway: sandboxGateway,
				isAdmin: false,
				now: new Date('2027-01-02T07:00:00.000Z'),
			}),
		).rejects.toMatchObject({
			statusCode: 403,
			code: 'SANDBOX_ADMIN_ONLY',
		});

		// 2. Admin Sandbox order uses TEST- prefix
		const sandboxCheckout = await createOrReuseCourseQrisOrder(db, {
			userId: adminUser.id,
			userName: adminUser.name,
			userEmail: adminUser.email,
			courseSlug: 'astro-cloudflare-from-zero',
			course: sampleCourse,
			gateway: sandboxGateway,
			isAdmin: true,
			now: new Date('2027-01-02T07:00:00.000Z'),
		});
		expect(sandboxCheckout.created).toBe(true);
		expect(sandboxCheckout.order.id.startsWith('TEST-FSK-ORD-')).toBe(true);

		// 3. Pending Sandbox order is hidden when querying in Production mode
		expect(
			await getActivePendingCourseOrder(db, {
				userId: adminUser.id,
				courseSlug: 'astro-cloudflare-from-zero',
				isSandbox: false,
				now: new Date('2027-01-02T07:01:00.000Z'),
			}),
		).toBeNull();
		expect(
			await getActivePendingCourseOrder(db, {
				userId: adminUser.id,
				courseSlug: 'astro-cloudflare-from-zero',
				isSandbox: true,
				now: new Date('2027-01-02T07:01:00.000Z'),
			}),
		).not.toBeNull();

		// 4. Settling a TEST- order enrolls admin for end-to-end verification,
		//    but skips public sales counts, unlock threshold, and permanent backer badge.
		const sig = await computeMidtransSignature({
			orderId: sandboxCheckout.order.id,
			statusCode: '200',
			grossAmount: '24404.00',
			serverKey,
		});
		const event = await sandboxGateway.verifyAndParseWebhook({
			transaction_id: 'mid-tx-sb-1',
			order_id: sandboxCheckout.order.id,
			status_code: '200',
			gross_amount: '24404.00',
			payment_type: 'qris',
			transaction_status: 'settlement',
			fraud_status: 'accept',
			settlement_time: '2027-01-02 14:02:00',
			signature_key: sig,
		});
		const settled = await applyVerifiedPaymentEvent(db, { event });
		expect(settled.settledNow).toBe(true);
		expect(settled.order.status).toBe('paid');

		const detailStats = await getCourseDetailStats(db, {
			courseSlug: 'astro-cloudflare-from-zero',
			viewerUserId: adminUser.id,
		});
		expect(detailStats.viewerEnrollment?.source).toBe('purchased');
		expect(detailStats.paidSalesCount).toBe(0);

		const catalogCounts = await getAllCoursesCatalogCounts(db);
		expect(catalogCounts.get('astro-cloudflare-from-zero')?.paidSalesCount ?? 0).toBe(0);

		const adminBadges = await listUserBadges(db, adminUser.id);
		expect(adminBadges.map((b) => b.slug)).not.toContain('course_backer');

		// 5. Course remains locked for free enrollment (TEST- sales never unlock it)
		await expect(
			enrollInUnlockedCourse(db, {
				userId: regularMember.id,
				courseSlug: 'astro-cloudflare-from-zero',
				course: {
					...sampleCourse,
					pricing: {
						...sampleCourse.pricing,
						unlockSalesTarget: 1,
					},
				},
				now: new Date('2027-01-02T07:05:00.000Z'),
			}),
		).rejects.toMatchObject({
			statusCode: 403,
			code: 'COURSE_LOCKED_PAID',
		});

		// 6. Validly signed unknown order_id (Midtrans "Test notification URL") yields ORDER_NOT_FOUND
		//    which the webhook route converts to HTTP 200 OK.
		const dummySig = await computeMidtransSignature({
			orderId: 'midtrans-dummy-ping-12345',
			statusCode: '200',
			grossAmount: '24404.00',
			serverKey,
		});
		const dummyEvent = await sandboxGateway.verifyAndParseWebhook({
			transaction_id: 'mid-tx-dummy',
			order_id: 'midtrans-dummy-ping-12345',
			status_code: '200',
			gross_amount: '24404.00',
			payment_type: 'qris',
			transaction_status: 'settlement',
			signature_key: dummySig,
		});
		await expect(
			applyVerifiedPaymentEvent(db, { event: dummyEvent }),
		).rejects.toMatchObject({
			statusCode: 404,
			code: 'ORDER_NOT_FOUND',
		});
	});

	it('marks an expired pending QRIS order as expired and creates a fresh order on retry', async () => {
		const auth = createAuth(buildRuntimeEnv(harness.d1));
		const ctx = await auth.$context;
		const db = createDb(harness.d1);

		const buyer = await ctx.internalAdapter.createUser(
			{
				name: 'Retry Buyer',
				email: 'retry-buyer@example.com',
				emailVerified: true,
			},
			{ method: 'email-password' },
		);

		let chargeCalls = 0;
		const gateway = new MidtransQrisGateway({
			serverKey: 'SB-Mid-server-integrationSecret',
			isProduction: true,
			fetchImpl: async (_input, init) => {
				chargeCalls += 1;
				const reqBody = JSON.parse(String(init?.body)) as {
					transaction_details: { order_id: string };
				};
				return new Response(
					JSON.stringify({
						status_code: '201',
						transaction_id: `mid-tx-retry-${chargeCalls}`,
						order_id: reqBody.transaction_details.order_id,
						gross_amount: '24404.00',
						payment_type: 'qris',
						transaction_status: 'pending',
						qr_string: `000201010212-QR-RETRY-${chargeCalls}`,
						// 2027-01-02 12:15:00 WIB = 2027-01-02T05:15:00Z
						expiry_time: chargeCalls === 1 ? '2027-01-02 12:15:00' : '2027-01-02 13:00:00',
					}),
					{ status: 201, headers: { 'Content-Type': 'application/json' } },
				);
			},
		});

		const first = await createOrReuseCourseQrisOrder(db, {
			userId: buyer.id,
			userName: buyer.name,
			userEmail: buyer.email,
			courseSlug: 'astro-cloudflare-from-zero',
			course: sampleCourse,
			gateway,
			now: new Date('2027-01-02T05:00:00.000Z'),
		});
		expect(first.created).toBe(true);

		// Retry 20 minutes later, after the first QRIS expiry window has elapsed
		const second = await createOrReuseCourseQrisOrder(db, {
			userId: buyer.id,
			userName: buyer.name,
			userEmail: buyer.email,
			courseSlug: 'astro-cloudflare-from-zero',
			course: sampleCourse,
			gateway,
			now: new Date('2027-01-02T05:20:00.000Z'),
		});
		expect(second.created).toBe(true);
		expect(second.order.id).not.toBe(first.order.id);
		expect(chargeCalls).toBe(2);

		const [firstStored] = await db
			.select({ status: schema.courseOrder.status })
			.from(schema.courseOrder)
			.where(eq(schema.courseOrder.id, first.order.id))
			.limit(1);
		expect(firstStored?.status).toBe('expired');
	});
});
