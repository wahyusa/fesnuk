import { and, count, desc, eq, inArray, isNotNull, notLike, sql } from 'drizzle-orm';
import { type Database, schema } from '../db/index';
import type { CourseEnrollmentSource } from '../db/schema/courses';

export const SANDBOX_ORDER_ID_PREFIX = 'TEST-';

export function isSandboxOrderId(orderId: string): boolean {
	return orderId.startsWith(SANDBOX_ORDER_ID_PREFIX);
}

/**
 * Drizzle SQL filter for paid orders that count toward public community sales totals
 * and automatic 69-sales unlocks (excludes Midtrans Sandbox `TEST-` orders).
 */
export function countsTowardPublicSales() {
	return and(
		// Refunded sales still count, so a refund can never lock an unlocked course again.
		inArray(schema.courseOrder.status, ['paid', 'refunded']),
		notLike(schema.courseOrder.id, `${SANDBOX_ORDER_ID_PREFIX}%`),
	)!;
}

export interface CourseCatalogCounts {
	paidSalesCount: number;
	enrolledCount: number;
	completedCount: number;
}

export interface PublicCourseMember {
	name: string;
	username: string | null;
	displayUsername: string | null;
	userNumber: number | null;
	image: string | null;
	timestamp: Date;
}

export interface ViewerCourseEnrollment {
	id: string;
	source: CourseEnrollmentSource;
	enrolledAt: Date;
	completedAt: Date | null;
}

export interface CourseDetailStats extends CourseCatalogCounts {
	enrolledMembers: PublicCourseMember[];
	finishedMembers: PublicCourseMember[];
	viewerEnrollment: ViewerCourseEnrollment | null;
}

const EMPTY_COUNTS: CourseCatalogCounts = {
	paidSalesCount: 0,
	enrolledCount: 0,
	completedCount: 0,
};

/**
 * Fetches aggregate sales, enrolled, and finished counts across all courses in two
 * grouped SQL queries (avoiding per-course N+1 D1 queries on `/courses`).
 */
export async function getAllCoursesCatalogCounts(
	db: Database,
): Promise<Map<string, CourseCatalogCounts>> {
	const [salesRows, enrollmentRows] = await Promise.all([
		db
			.select({
				courseSlug: schema.courseOrder.courseSlug,
				paidSalesCount: count(),
			})
			.from(schema.courseOrder)
			.where(countsTowardPublicSales())
			.groupBy(schema.courseOrder.courseSlug),
		db
			.select({
				courseSlug: schema.courseEnrollment.courseSlug,
				enrolledCount: count(),
				completedCount: sql<number>`sum(case when ${schema.courseEnrollment.completedAt} is not null then 1 else 0 end)`,
			})
			.from(schema.courseEnrollment)
			.groupBy(schema.courseEnrollment.courseSlug),
	]);

	const map = new Map<string, CourseCatalogCounts>();

	for (const row of salesRows) {
		const existing = map.get(row.courseSlug) ?? { ...EMPTY_COUNTS };
		existing.paidSalesCount = Number(row.paidSalesCount) || 0;
		map.set(row.courseSlug, existing);
	}

	for (const row of enrollmentRows) {
		const existing = map.get(row.courseSlug) ?? { ...EMPTY_COUNTS };
		existing.enrolledCount = Number(row.enrolledCount) || 0;
		existing.completedCount = Number(row.completedCount) || 0;
		map.set(row.courseSlug, existing);
	}

	return map;
}

/**
 * Fetches live runtime metrics, public enrolled/finished member rosters (excluding private fields
 * such as `email`), and the current viewer's enrollment record for `/courses/[slug]`.
 */
export async function getCourseDetailStats(
	db: Database,
	params: {
		courseSlug: string;
		viewerUserId?: string | null;
		memberLimit?: number;
	},
): Promise<CourseDetailStats> {
	const limit = params.memberLimit ?? 25;

	const [salesCountRows, enrollmentAggRows, enrolledRows, finishedRows, viewerRows] =
		await Promise.all([
			db
				.select({ paidSalesCount: count() })
				.from(schema.courseOrder)
				.where(
					and(
						eq(schema.courseOrder.courseSlug, params.courseSlug),
						countsTowardPublicSales(),
					),
				),
			db
				.select({
					enrolledCount: count(),
					completedCount: sql<number>`sum(case when ${schema.courseEnrollment.completedAt} is not null then 1 else 0 end)`,
				})
				.from(schema.courseEnrollment)
				.where(eq(schema.courseEnrollment.courseSlug, params.courseSlug)),
			db
				.select({
					name: schema.user.name,
					username: schema.user.username,
					displayUsername: schema.user.displayUsername,
					userNumber: schema.user.userNumber,
					image: schema.user.image,
					enrolledAt: schema.courseEnrollment.enrolledAt,
				})
				.from(schema.courseEnrollment)
				.innerJoin(schema.user, eq(schema.courseEnrollment.userId, schema.user.id))
				.where(eq(schema.courseEnrollment.courseSlug, params.courseSlug))
				.orderBy(desc(schema.courseEnrollment.enrolledAt))
				.limit(limit),
			db
				.select({
					name: schema.user.name,
					username: schema.user.username,
					displayUsername: schema.user.displayUsername,
					userNumber: schema.user.userNumber,
					image: schema.user.image,
					completedAt: schema.courseEnrollment.completedAt,
				})
				.from(schema.courseEnrollment)
				.innerJoin(schema.user, eq(schema.courseEnrollment.userId, schema.user.id))
				.where(
					and(
						eq(schema.courseEnrollment.courseSlug, params.courseSlug),
						isNotNull(schema.courseEnrollment.completedAt),
					),
				)
				.orderBy(desc(schema.courseEnrollment.completedAt))
				.limit(limit),
			params.viewerUserId
				? db
						.select({
							id: schema.courseEnrollment.id,
							source: schema.courseEnrollment.source,
							enrolledAt: schema.courseEnrollment.enrolledAt,
							completedAt: schema.courseEnrollment.completedAt,
						})
						.from(schema.courseEnrollment)
						.where(
							and(
								eq(schema.courseEnrollment.courseSlug, params.courseSlug),
								eq(schema.courseEnrollment.userId, params.viewerUserId),
							),
						)
						.limit(1)
				: Promise.resolve([]),
		]);

	return {
		paidSalesCount: Number(salesCountRows[0]?.paidSalesCount) || 0,
		enrolledCount: Number(enrollmentAggRows[0]?.enrolledCount) || 0,
		completedCount: Number(enrollmentAggRows[0]?.completedCount) || 0,
		enrolledMembers: enrolledRows.map((row) => ({
			name: row.name,
			username: row.username,
			displayUsername: row.displayUsername,
			userNumber: row.userNumber,
			image: row.image,
			timestamp: row.enrolledAt,
		})),
		finishedMembers: finishedRows.map((row) => ({
			name: row.name,
			username: row.username,
			displayUsername: row.displayUsername,
			userNumber: row.userNumber,
			image: row.image,
			timestamp: row.completedAt!,
		})),
		viewerEnrollment: viewerRows[0] ?? null,
	};
}
