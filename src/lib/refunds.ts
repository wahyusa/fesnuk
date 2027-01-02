import { and, eq, ne, notLike } from 'drizzle-orm';
import { type Database, schema } from '../db/index';
import { isSandboxOrderId, SANDBOX_ORDER_ID_PREFIX } from './course-stats';

/**
 * Removes what a refunded order paid for. Anything another paid order covers is kept.
 * Safe to run again if Midtrans retries the notification.
 */
export async function revokeRefundedOrderAccess(
	db: Database,
	order: { id: string; userId: string; courseSlug: string },
): Promise<void> {
	const { courseOrder, courseEnrollment, courseCertificate, userBadge } = schema;

	// A sandbox payment never covers a real one.
	const paidOrders = await db
		.select({ id: courseOrder.id, courseSlug: courseOrder.courseSlug })
		.from(courseOrder)
		.where(
			and(
				eq(courseOrder.userId, order.userId),
				eq(courseOrder.status, 'paid'),
				ne(courseOrder.id, order.id),
				isSandboxOrderId(order.id)
					? undefined
					: notLike(courseOrder.id, `${SANDBOX_ORDER_ID_PREFIX}%`),
			),
		);

	const replacement = paidOrders.find((paid) => paid.courseSlug === order.courseSlug);
	if (replacement) {
		await db
			.update(courseEnrollment)
			.set({ orderId: replacement.id })
			.where(eq(courseEnrollment.orderId, order.id));
		return;
	}

	await db.delete(courseEnrollment).where(eq(courseEnrollment.orderId, order.id));

	// Keep the certificate if the member still has access another way (e.g. free unlock).
	const [enrollment] = await db
		.select({ id: courseEnrollment.id })
		.from(courseEnrollment)
		.where(
			and(
				eq(courseEnrollment.userId, order.userId),
				eq(courseEnrollment.courseSlug, order.courseSlug),
			),
		)
		.limit(1);
	if (!enrollment) {
		await db
			.delete(courseCertificate)
			.where(
				and(
					eq(courseCertificate.userId, order.userId),
					eq(courseCertificate.courseSlug, order.courseSlug),
				),
			);
	}

	// Sandbox orders never grant the backer badge, so they never remove it.
	if (!isSandboxOrderId(order.id) && paidOrders.length === 0) {
		await db
			.delete(userBadge)
			.where(and(eq(userBadge.userId, order.userId), eq(userBadge.badgeSlug, 'course_backer')));
	}
}
