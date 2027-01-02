import { and, count, desc, eq, isNull, ne } from 'drizzle-orm';
import { type Database, schema } from '../db/index';
import type { CourseOrderStatus } from '../db/schema/courses';
import { awardBadgeIfMissing } from './badge-awards';
import {
	CourseActionError,
	courseApiJsonResponse,
} from './course-progress';
import {
	countsTowardPublicSales,
	isSandboxOrderId,
	SANDBOX_ORDER_ID_PREFIX,
} from './course-stats';
import {
	type CourseFrontmatter,
	evaluateCourseUnlockStatus,
} from './courses';
import { revokeRefundedOrderAccess } from './refunds';
import {
	type PaymentGateway,
	PaymentGatewayError,
	type VerifiedPaymentEvent,
} from './payments/types';

const ORDER_ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MIN_REUSE_REMAINING_MS = 60_000;

export interface CourseOrderRecord {
	id: string;
	userId: string;
	courseSlug: string;
	amountIdr: number;
	provider: string;
	providerRef: string | null;
	qrString: string | null;
	qrUrl: string | null;
	status: CourseOrderStatus;
	expiresAt: Date | null;
	paidAt: Date | null;
	createdAt: Date;
}

export interface SerializedCourseOrder {
	id: string;
	courseSlug: string;
	amountIdr: number;
	currency: 'IDR';
	provider: string;
	qrString: string | null;
	qrUrl: string | null;
	status: CourseOrderStatus;
	expiresAt: string | null;
	paidAt: string | null;
	createdAt: string;
}

export function generateCourseOrderId(options?: {
	now?: Date;
	isSandbox?: boolean;
}): string {
	const now = options?.now ?? new Date();
	const bytes = new Uint8Array(6);
	crypto.getRandomValues(bytes);
	let suffix = '';
	for (let i = 0; i < bytes.length; i++) {
		suffix += ORDER_ID_ALPHABET[bytes[i]! & 31];
	}
	const tsPart = now.getTime().toString(36).toUpperCase();
	const prefix = options?.isSandbox ? SANDBOX_ORDER_ID_PREFIX : '';
	return `${prefix}FSK-ORD-${tsPart}-${suffix}`;
}

export function serializeCourseOrder(
	order: CourseOrderRecord,
): SerializedCourseOrder {
	return {
		id: order.id,
		courseSlug: order.courseSlug,
		amountIdr: order.amountIdr,
		currency: 'IDR',
		provider: order.provider,
		qrString: order.qrString,
		qrUrl: order.qrUrl,
		status: order.status,
		expiresAt: order.expiresAt ? order.expiresAt.toISOString() : null,
		paidAt: order.paidAt ? order.paidAt.toISOString() : null,
		createdAt: order.createdAt.toISOString(),
	};
}

async function readCourseOrderById(
	db: Database,
	orderId: string,
): Promise<CourseOrderRecord | null> {
	const [row] = await db
		.select()
		.from(schema.courseOrder)
		.where(eq(schema.courseOrder.id, orderId))
		.limit(1);
	return row ?? null;
}

/**
 * Finds the viewer's active pending QRIS order for a course, automatically marking
 * past-expiry pending rows as `'expired'` so stale QR codes are never shown.
 */
export async function getActivePendingCourseOrder(
	db: Database,
	params: {
		userId: string;
		courseSlug: string;
		isSandbox?: boolean;
		now?: Date;
	},
): Promise<CourseOrderRecord | null> {
	const now = params.now ?? new Date();
	const pendingOrders = await db
		.select()
		.from(schema.courseOrder)
		.where(
			and(
				eq(schema.courseOrder.userId, params.userId),
				eq(schema.courseOrder.courseSlug, params.courseSlug),
				eq(schema.courseOrder.status, 'pending'),
			),
		)
		.orderBy(desc(schema.courseOrder.createdAt))
		.limit(5);

	for (const order of pendingOrders) {
		if (order.expiresAt && order.expiresAt.getTime() <= now.getTime()) {
			await db
				.update(schema.courseOrder)
				.set({ status: 'expired' })
				.where(
					and(
						eq(schema.courseOrder.id, order.id),
						eq(schema.courseOrder.status, 'pending'),
					),
				);
			continue;
		}

		if (
			typeof params.isSandbox === 'boolean' &&
			isSandboxOrderId(order.id) !== params.isSandbox
		) {
			continue;
		}

		if (order.qrUrl || order.qrString) {
			return order;
		}
	}

	return null;
}

/**
 * Creates a new IDR QRIS charge for a locked paid course, or reuses an active
 * non-expired pending QRIS order for the same user & course.
 */
export async function createOrReuseCourseQrisOrder(
	db: Database,
	params: {
		userId: string;
		userName: string;
		userEmail: string;
		courseSlug: string;
		course: Pick<CourseFrontmatter, 'title' | 'pricing' | 'publishedAt'>;
		gateway: PaymentGateway;
		isAdmin?: boolean;
		now?: Date;
	},
): Promise<{ order: CourseOrderRecord; created: boolean }> {
	if (params.gateway.isSandbox && !params.isAdmin) {
		throw new CourseActionError(
			403,
			'SANDBOX_ADMIN_ONLY',
			'Checkout is currently in payment gateway verification mode and restricted to administrators.',
		);
	}

	const now = params.now ?? new Date();

	const [existingEnrollment] = await db
		.select({ id: schema.courseEnrollment.id })
		.from(schema.courseEnrollment)
		.where(
			and(
				eq(schema.courseEnrollment.userId, params.userId),
				eq(schema.courseEnrollment.courseSlug, params.courseSlug),
			),
		)
		.limit(1);

	if (existingEnrollment) {
		throw new CourseActionError(
			409,
			'ALREADY_ENROLLED',
			'You are already enrolled in this course.',
		);
	}

	const [salesRow] = await db
		.select({ paidSalesCount: count() })
		.from(schema.courseOrder)
		.where(
			and(
				eq(schema.courseOrder.courseSlug, params.courseSlug),
				countsTowardPublicSales(),
			),
		);

	const unlock = evaluateCourseUnlockStatus({
		pricing: params.course.pricing,
		publishedAt: params.course.publishedAt,
		paidSalesCount: Number(salesRow?.paidSalesCount) || 0,
		now,
	});

	if (unlock.isFreeUnlocked) {
		throw new CourseActionError(
			409,
			'COURSE_UNLOCKED_FREE',
			'This course is already unlocked for free — enroll directly without payment.',
		);
	}

	const activeOrder = await getActivePendingCourseOrder(db, {
		userId: params.userId,
		courseSlug: params.courseSlug,
		isSandbox: params.gateway.isSandbox,
		now,
	});

	if (
		activeOrder &&
		activeOrder.provider === params.gateway.provider &&
		activeOrder.amountIdr === params.course.pricing.amountIdr &&
		(!activeOrder.expiresAt ||
			activeOrder.expiresAt.getTime() - now.getTime() > MIN_REUSE_REMAINING_MS)
	) {
		return { order: activeOrder, created: false };
	}

	const orderId = generateCourseOrderId({
		now,
		isSandbox: params.gateway.isSandbox,
	});
	await db.insert(schema.courseOrder).values({
		id: orderId,
		userId: params.userId,
		courseSlug: params.courseSlug,
		amountIdr: params.course.pricing.amountIdr,
		provider: params.gateway.provider,
		status: 'pending',
		createdAt: now,
	});

	let charge;
	try {
		charge = await params.gateway.createQrisCharge({
			orderId,
			amountIdr: params.course.pricing.amountIdr,
			itemId: params.courseSlug,
			itemName: params.course.title,
			customerName: params.userName,
			customerEmail: params.userEmail,
		});
	} catch (error) {
		await db
			.delete(schema.courseOrder)
			.where(
				and(
					eq(schema.courseOrder.id, orderId),
					isNull(schema.courseOrder.providerRef),
				),
			);
		throw error;
	}

	await db
		.update(schema.courseOrder)
		.set({
			providerRef: charge.providerRef,
			qrString: charge.qrString,
			qrUrl: charge.qrUrl,
			expiresAt: charge.expiresAt,
		})
		.where(eq(schema.courseOrder.id, orderId));

	const stored = await readCourseOrderById(db, orderId);
	return { order: stored!, created: true };
}

async function grantPaidOrderEntitlements(
	db: Database,
	order: CourseOrderRecord,
	paidAt: Date,
): Promise<void> {
	await db
		.insert(schema.courseEnrollment)
		.values({
			id: crypto.randomUUID(),
			userId: order.userId,
			courseSlug: order.courseSlug,
			source: 'purchased',
			orderId: order.id,
			enrolledAt: paidAt,
		})
		.onConflictDoNothing();

	// Skip permanent backer badges for Sandbox TEST- orders so test payments never pollute badges.
	if (!isSandboxOrderId(order.id)) {
		await awardBadgeIfMissing(db, {
			userId: order.userId,
			badgeSlug: 'course_backer',
		});
	}
}

/**
 * Applies a cryptographically verified webhook or status-poll payment event idempotently:
 * - Verifies provider and exact IDR amount match the stored `course_order`.
 * - Never downgrades an already `'paid'` order on out-of-order `expire`/`cancel` events.
 * - On `'paid'`, marks the order paid, enrolls the member (`source = 'purchased'`),
 *   and awards the `"69 Club Backer"` (`course_backer`) badge.
 */
export async function applyVerifiedPaymentEvent(
	db: Database,
	params: {
		event: VerifiedPaymentEvent;
		now?: Date;
	},
): Promise<{ order: CourseOrderRecord; settledNow: boolean }> {
	const now = params.now ?? new Date();
	const existing = await readCourseOrderById(db, params.event.orderId);

	if (!existing) {
		throw new CourseActionError(
			404,
			'ORDER_NOT_FOUND',
			`Order "${params.event.orderId}" was not found.`,
		);
	}

	if (existing.provider !== params.event.provider) {
		throw new CourseActionError(
			400,
			'PROVIDER_MISMATCH',
			`Order "${existing.id}" belongs to provider "${existing.provider}", not "${params.event.provider}".`,
		);
	}

	if (existing.amountIdr !== params.event.grossAmountIdr) {
		throw new CourseActionError(
			400,
			'AMOUNT_MISMATCH',
			`Verified amount Rp${params.event.grossAmountIdr} does not match order amount Rp${existing.amountIdr}.`,
		);
	}

	// A refund is final: late or repeated notifications must not restore access.
	if (existing.status === 'refunded' || params.event.status === 'refunded') {
		await db
			.update(schema.courseOrder)
			.set({ status: 'refunded', paidAt: existing.paidAt ?? now })
			.where(eq(schema.courseOrder.id, existing.id));
		await revokeRefundedOrderAccess(db, existing);
		return { order: (await readCourseOrderById(db, existing.id))!, settledNow: false };
	}

	if (existing.status === 'paid') {
		await grantPaidOrderEntitlements(
			db,
			existing,
			existing.paidAt ?? params.event.paidAt ?? now,
		);
		return { order: existing, settledNow: false };
	}

	if (params.event.status === 'paid') {
		const paidAt = params.event.paidAt ?? now;
		await db
			.update(schema.courseOrder)
			.set({
				status: 'paid',
				paidAt,
				providerRef: params.event.providerRef ?? existing.providerRef,
			})
			.where(and(eq(schema.courseOrder.id, existing.id), ne(schema.courseOrder.status, 'refunded')));

		const updated = (await readCourseOrderById(db, existing.id))!;
		if (updated.status !== 'paid') return { order: updated, settledNow: false };
		await grantPaidOrderEntitlements(db, updated, paidAt);
		return { order: updated, settledNow: true };
	}

	if (
		existing.status === 'pending' &&
		(params.event.status === 'expired' || params.event.status === 'failed')
	) {
		await db
			.update(schema.courseOrder)
			.set({
				status: params.event.status,
				providerRef: params.event.providerRef ?? existing.providerRef,
			})
			.where(and(eq(schema.courseOrder.id, existing.id), eq(schema.courseOrder.status, 'pending')));

		const updated = (await readCourseOrderById(db, existing.id))!;
		return { order: updated, settledNow: false };
	}

	return { order: existing, settledNow: false };
}

/**
 * Allows an authenticated member to check & reconcile their own QRIS order status directly
 * against the payment provider (useful when webhooks are delayed or on localhost).
 */
export async function reconcileUserCourseOrderStatus(
	db: Database,
	params: {
		orderId: string;
		userId: string;
		gateway: PaymentGateway | null;
		now?: Date;
	},
): Promise<{ order: CourseOrderRecord; settledNow: boolean }> {
	const existing = await readCourseOrderById(db, params.orderId);
	if (!existing || existing.userId !== params.userId) {
		throw new CourseActionError(
			404,
			'ORDER_NOT_FOUND',
			'Order not found.',
		);
	}

	if (existing.status === 'paid') {
		await grantPaidOrderEntitlements(
			db,
			existing,
			existing.paidAt ?? params.now ?? new Date(),
		);
		return { order: existing, settledNow: false };
	}

	if (!params.gateway) {
		throw new PaymentGatewayError(
			503,
			'PAYMENT_UNAVAILABLE',
			'Payment gateway is not configured.',
		);
	}

	const event = await params.gateway.getOrderStatus(existing.id);
	return applyVerifiedPaymentEvent(db, {
		event,
		now: params.now,
	});
}

export function handleOrderOrPaymentError(error: unknown): Response {
	if (error instanceof CourseActionError) {
		return courseApiJsonResponse(
			{ code: error.code, message: error.message },
			error.statusCode,
		);
	}
	if (error instanceof PaymentGatewayError) {
		return courseApiJsonResponse(
			{ code: error.code, message: error.message },
			error.statusCode,
		);
	}
	throw error;
}
