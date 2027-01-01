import { and, count, desc, eq } from 'drizzle-orm';
import { type Database, schema } from '../db/index';
import type { CourseEnrollmentSource } from '../db/schema/courses';
import {
	type CourseProgressAndCertificateEvaluation,
	evaluateCourseProgressAndCertificate,
	generateCertificateCode,
	isValidCertificateCode,
	normalizeCertificateCode,
	type StoredCertificateSnapshot,
} from './certificates';
import {
	type CourseFrontmatter,
	type CourseLesson,
	evaluateCourseUnlockStatus,
} from './courses';
import { countsTowardPublicSales } from './course-stats';

export class CourseActionError extends Error {
	readonly statusCode: number;
	readonly code: string;

	constructor(statusCode: number, code: string, message: string) {
		super(message);
		this.name = 'CourseActionError';
		this.statusCode = statusCode;
		this.code = code;
	}
}

export interface EnrollmentRecord {
	id: string;
	userId: string;
	courseSlug: string;
	source: CourseEnrollmentSource;
	enrolledAt: Date;
	completedAt: Date | null;
}

export interface PublicCertificateDetails extends StoredCertificateSnapshot {
	courseSlug: string;
	recipient: {
		name: string;
		username: string | null;
		displayUsername: string | null;
		userNumber: number | null;
		image: string | null;
	};
}

export interface UserCertificateSummary extends StoredCertificateSnapshot {
	courseSlug: string;
}

export async function enrollInUnlockedCourse(
	db: Database,
	params: {
		userId: string;
		courseSlug: string;
		course: Pick<CourseFrontmatter, 'pricing' | 'publishedAt'>;
		isAdmin?: boolean;
		now?: Date;
	},
): Promise<{ enrollment: EnrollmentRecord; created: boolean }> {
	const existing = await db
		.select({
			id: schema.courseEnrollment.id,
			userId: schema.courseEnrollment.userId,
			courseSlug: schema.courseEnrollment.courseSlug,
			source: schema.courseEnrollment.source,
			enrolledAt: schema.courseEnrollment.enrolledAt,
			completedAt: schema.courseEnrollment.completedAt,
		})
		.from(schema.courseEnrollment)
		.where(
			and(
				eq(schema.courseEnrollment.userId, params.userId),
				eq(schema.courseEnrollment.courseSlug, params.courseSlug),
			),
		)
		.limit(1);

	if (existing[0]) {
		return { enrollment: existing[0], created: false };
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
		now: params.now,
	});

	let source: CourseEnrollmentSource;
	if (unlock.isFreeUnlocked) {
		switch (unlock.reason) {
			case 'free_price':
				source = 'free';
				break;
			case 'sales_target_reached':
				source = 'community_unlocked';
				break;
			case 'time_window_elapsed':
				source = 'time_unlocked';
				break;
			default:
				source = 'free';
		}
	} else if (params.isAdmin) {
		source = 'admin';
	} else {
		throw new CourseActionError(
			403,
			'COURSE_LOCKED_PAID',
			'This course requires purchase until it reaches 69 community sales or 90 days.',
		);
	}

	const now = params.now ?? new Date();
	await db
		.insert(schema.courseEnrollment)
		.values({
			id: crypto.randomUUID(),
			userId: params.userId,
			courseSlug: params.courseSlug,
			source,
			enrolledAt: now,
		})
		.onConflictDoNothing();

	const [stored] = await db
		.select({
			id: schema.courseEnrollment.id,
			userId: schema.courseEnrollment.userId,
			courseSlug: schema.courseEnrollment.courseSlug,
			source: schema.courseEnrollment.source,
			enrolledAt: schema.courseEnrollment.enrolledAt,
			completedAt: schema.courseEnrollment.completedAt,
		})
		.from(schema.courseEnrollment)
		.where(
			and(
				eq(schema.courseEnrollment.userId, params.userId),
				eq(schema.courseEnrollment.courseSlug, params.courseSlug),
			),
		)
		.limit(1);

	return { enrollment: stored!, created: true };
}

async function readUserCertificate(
	db: Database,
	userId: string,
	courseSlug: string,
): Promise<StoredCertificateSnapshot | null> {
	const [cert] = await db
		.select({
			code: schema.courseCertificate.code,
			issuedAt: schema.courseCertificate.issuedAt,
			certifiedVersion: schema.courseCertificate.certifiedVersion,
			patchedAt: schema.courseCertificate.patchedAt,
		})
		.from(schema.courseCertificate)
		.where(
			and(
				eq(schema.courseCertificate.userId, userId),
				eq(schema.courseCertificate.courseSlug, courseSlug),
			),
		)
		.limit(1);

	return cert ?? null;
}

async function readCompletedLessonIds(
	db: Database,
	userId: string,
	courseSlug: string,
): Promise<string[]> {
	const rows = await db
		.select({ lessonId: schema.courseLessonProgress.lessonId })
		.from(schema.courseLessonProgress)
		.where(
			and(
				eq(schema.courseLessonProgress.userId, userId),
				eq(schema.courseLessonProgress.courseSlug, courseSlug),
			),
		);
	return rows.map((row) => row.lessonId);
}

export async function getViewerCourseLearningState(
	db: Database,
	params: {
		userId: string;
		courseSlug: string;
		course: Pick<CourseFrontmatter, 'syllabus' | 'contentVersion'>;
	},
): Promise<{
	completedLessonIds: string[];
	certificate: StoredCertificateSnapshot | null;
	evaluation: CourseProgressAndCertificateEvaluation<CourseLesson>;
}> {
	const [completedLessonIds, certificate] = await Promise.all([
		readCompletedLessonIds(db, params.userId, params.courseSlug),
		readUserCertificate(db, params.userId, params.courseSlug),
	]);

	const evaluation = evaluateCourseProgressAndCertificate({
		syllabus: params.course.syllabus,
		courseContentVersion: params.course.contentVersion,
		completedLessonIds,
		certificate,
	});

	return {
		completedLessonIds: evaluation.completedLessonIds,
		certificate,
		evaluation,
	};
}

export async function setLessonCompletion(
	db: Database,
	params: {
		userId: string;
		courseSlug: string;
		course: Pick<CourseFrontmatter, 'syllabus' | 'contentVersion'>;
		lessonId: string;
		completed: boolean;
		now?: Date;
	},
): Promise<{
	completedLessonIds: string[];
	certificate: StoredCertificateSnapshot | null;
	evaluation: CourseProgressAndCertificateEvaluation<CourseLesson>;
}> {
	const lessonExists = params.course.syllabus.some(
		(lesson) => lesson.id === params.lessonId,
	);
	if (!lessonExists) {
		throw new CourseActionError(
			400,
			'UNKNOWN_LESSON',
			`Lesson "${params.lessonId}" does not exist in course "${params.courseSlug}".`,
		);
	}

	const [enrollment] = await db
		.select({
			id: schema.courseEnrollment.id,
			completedAt: schema.courseEnrollment.completedAt,
		})
		.from(schema.courseEnrollment)
		.where(
			and(
				eq(schema.courseEnrollment.userId, params.userId),
				eq(schema.courseEnrollment.courseSlug, params.courseSlug),
			),
		)
		.limit(1);

	if (!enrollment) {
		throw new CourseActionError(
			403,
			'NOT_ENROLLED',
			'Enroll in the course before recording lesson progress.',
		);
	}

	const now = params.now ?? new Date();

	if (params.completed) {
		await db
			.insert(schema.courseLessonProgress)
			.values({
				id: crypto.randomUUID(),
				userId: params.userId,
				courseSlug: params.courseSlug,
				lessonId: params.lessonId,
				completedAt: now,
			})
			.onConflictDoNothing();
	} else {
		await db
			.delete(schema.courseLessonProgress)
			.where(
				and(
					eq(schema.courseLessonProgress.userId, params.userId),
					eq(schema.courseLessonProgress.courseSlug, params.courseSlug),
					eq(schema.courseLessonProgress.lessonId, params.lessonId),
				),
			);
	}

	const completedLessonIds = await readCompletedLessonIds(
		db,
		params.userId,
		params.courseSlug,
	);
	let certificate = await readUserCertificate(db, params.userId, params.courseSlug);

	let evaluation = evaluateCourseProgressAndCertificate({
		syllabus: params.course.syllabus,
		courseContentVersion: params.course.contentVersion,
		completedLessonIds,
		certificate,
	});

	if (evaluation.isAllCurrentLessonsCompleted) {
		if (!enrollment.completedAt) {
			await db
				.update(schema.courseEnrollment)
				.set({ completedAt: now })
				.where(eq(schema.courseEnrollment.id, enrollment.id));
		}

		// Issue lifetime certificate automatically on initial graduation
		if (!certificate) {
			for (let attempt = 0; attempt < 3; attempt++) {
				const code = generateCertificateCode();
				await db
					.insert(schema.courseCertificate)
					.values({
						id: crypto.randomUUID(),
						code,
						userId: params.userId,
						courseSlug: params.courseSlug,
						issuedAt: now,
						certifiedVersion: params.course.contentVersion,
						patchedAt: null,
					})
					.onConflictDoNothing();

				certificate = await readUserCertificate(db, params.userId, params.courseSlug);
				if (certificate) break;
			}

			evaluation = evaluateCourseProgressAndCertificate({
				syllabus: params.course.syllabus,
				courseContentVersion: params.course.contentVersion,
				completedLessonIds,
				certificate,
			});
		}
	}

	return {
		completedLessonIds: evaluation.completedLessonIds,
		certificate,
		evaluation,
	};
}

/**
 * Upgrades an existing lifetime certificate's `certifiedVersion` to `course.contentVersion`
 * once the member has finished all lessons in the updated syllabus, preserving original `issuedAt`.
 */
export async function patchCourseCertificate(
	db: Database,
	params: {
		userId: string;
		courseSlug: string;
		course: Pick<CourseFrontmatter, 'syllabus' | 'contentVersion'>;
		now?: Date;
	},
): Promise<StoredCertificateSnapshot> {
	const existing = await readUserCertificate(db, params.userId, params.courseSlug);
	if (!existing) {
		throw new CourseActionError(
			404,
			'CERTIFICATE_NOT_FOUND',
			'Complete the course first to earn your lifetime certificate.',
		);
	}

	if (existing.certifiedVersion >= params.course.contentVersion) {
		throw new CourseActionError(
			400,
			'ALREADY_LATEST_VERSION',
			'Your certificate is already on the latest curriculum version.',
		);
	}

	const completedLessonIds = await readCompletedLessonIds(
		db,
		params.userId,
		params.courseSlug,
	);
	const evaluation = evaluateCourseProgressAndCertificate({
		syllabus: params.course.syllabus,
		courseContentVersion: params.course.contentVersion,
		completedLessonIds,
		certificate: existing,
	});

	if (!evaluation.isAllCurrentLessonsCompleted) {
		throw new CourseActionError(
			400,
			'INCOMPLETE_NEW_MATERIAL',
			'Complete all newly added lessons before patching your certificate to the latest version.',
		);
	}

	const patchedAt = params.now ?? new Date();
	await db
		.update(schema.courseCertificate)
		.set({
			certifiedVersion: params.course.contentVersion,
			patchedAt,
		})
		.where(
			and(
				eq(schema.courseCertificate.userId, params.userId),
				eq(schema.courseCertificate.courseSlug, params.courseSlug),
			),
		);

	return (await readUserCertificate(db, params.userId, params.courseSlug))!;
}

export async function getPublicCertificateByCode(
	db: Database,
	rawCode: string,
): Promise<PublicCertificateDetails | null> {
	const normalized = normalizeCertificateCode(rawCode);
	if (!isValidCertificateCode(normalized)) {
		return null;
	}

	const [row] = await db
		.select({
			code: schema.courseCertificate.code,
			courseSlug: schema.courseCertificate.courseSlug,
			issuedAt: schema.courseCertificate.issuedAt,
			certifiedVersion: schema.courseCertificate.certifiedVersion,
			patchedAt: schema.courseCertificate.patchedAt,
			recipientName: schema.user.name,
			recipientUsername: schema.user.username,
			recipientDisplayUsername: schema.user.displayUsername,
			recipientUserNumber: schema.user.userNumber,
			recipientImage: schema.user.image,
		})
		.from(schema.courseCertificate)
		.innerJoin(schema.user, eq(schema.courseCertificate.userId, schema.user.id))
		.where(eq(schema.courseCertificate.code, normalized))
		.limit(1);

	if (!row) return null;

	return {
		code: row.code,
		courseSlug: row.courseSlug,
		issuedAt: row.issuedAt,
		certifiedVersion: row.certifiedVersion,
		patchedAt: row.patchedAt,
		recipient: {
			name: row.recipientName,
			username: row.recipientUsername,
			displayUsername: row.recipientDisplayUsername,
			userNumber: row.recipientUserNumber,
			image: row.recipientImage,
		},
	};
}

export async function listPublicUserCertificates(
	db: Database,
	userId: string,
): Promise<UserCertificateSummary[]> {
	return db
		.select({
			code: schema.courseCertificate.code,
			courseSlug: schema.courseCertificate.courseSlug,
			issuedAt: schema.courseCertificate.issuedAt,
			certifiedVersion: schema.courseCertificate.certifiedVersion,
			patchedAt: schema.courseCertificate.patchedAt,
		})
		.from(schema.courseCertificate)
		.where(eq(schema.courseCertificate.userId, userId))
		.orderBy(desc(schema.courseCertificate.issuedAt));
}

export function assertSameOriginRequest(request: Request): Response | null {
	const expectedOrigin = new URL(request.url).origin;
	const actualOrigin = request.headers.get('origin');
	if (!actualOrigin || actualOrigin !== expectedOrigin) {
		return new Response(
			JSON.stringify({
				code: 'INVALID_ORIGIN',
				message: 'Forbidden: invalid request origin.',
			}),
			{
				status: 403,
				headers: {
					'Content-Type': 'application/json',
					'Cache-Control': 'no-store',
				},
			},
		);
	}
	return null;
}

export function courseApiJsonResponse(
	body: Record<string, unknown>,
	status = 200,
): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			'Content-Type': 'application/json',
			'Cache-Control': 'no-store',
		},
	});
}

export function handleCourseActionError(error: unknown): Response {
	if (error instanceof CourseActionError) {
		return courseApiJsonResponse(
			{
				code: error.code,
				message: error.message,
			},
			error.statusCode,
		);
	}
	throw error;
}
