import { z } from 'astro/zod';

export const DEFAULT_COURSE_PRICE_IDR = 24_404;
export const DEFAULT_UNLOCK_SALES_TARGET = 69;
export const DEFAULT_FREE_AFTER_DAYS = 90;
const MS_PER_DAY = 86_400_000;

export const courseLessonSchema = z.object({
	id: z
		.string()
		.regex(
			/^[a-z0-9][a-z0-9-_]{1,63}$/,
			'Lesson id must be 2–64 lowercase alphanumeric, hyphen, or underscore characters.',
		),
	title: z.string().min(1).max(160),
	timestamp: z
		.string()
		.regex(/^\d{2}:\d{2}(?::\d{2})?$/, 'Timestamp must use MM:SS or HH:MM:SS format.'),
	durationSec: z.number().int().positive(),
	summary: z.string().max(300).optional(),
	addedInVersion: z.number().int().min(1).default(1),
	// Server-only lesson video reference; stripped from public views until enrolled.
	videoRef: z.string().min(1).optional(),
});

export const coursePricingSchema = z.object({
	amountIdr: z.number().int().min(0).default(DEFAULT_COURSE_PRICE_IDR),
	unlockSalesTarget: z.number().int().min(1).default(DEFAULT_UNLOCK_SALES_TARGET),
	freeAfterDays: z.number().int().min(1).default(DEFAULT_FREE_AFTER_DAYS),
});

export const courseMediaSchema = z.object({
	coverImage: z.string().min(1).optional(),
	teaserVideoUrl: z.url().optional(),
});

export const courseFrontmatterSchema = z
	.object({
		title: z.string().min(1).max(160),
		description: z.string().min(1).max(500),
		status: z.enum(['draft', 'published']).default('draft'),
		publishedAt: z.coerce.date(),
		contentVersion: z.number().int().min(1).default(1),
		media: courseMediaSchema.default({}),
		pricing: coursePricingSchema.default({
			amountIdr: DEFAULT_COURSE_PRICE_IDR,
			unlockSalesTarget: DEFAULT_UNLOCK_SALES_TARGET,
			freeAfterDays: DEFAULT_FREE_AFTER_DAYS,
		}),
		syllabus: z.array(courseLessonSchema).min(1),
	})
	.superRefine((course, ctx) => {
		const seenIds = new Set<string>();
		course.syllabus.forEach((lesson, index) => {
			if (seenIds.has(lesson.id)) {
				ctx.addIssue({
					code: 'custom',
					path: ['syllabus', index, 'id'],
					message: `Duplicate lesson id "${lesson.id}" in course syllabus.`,
				});
			}
			seenIds.add(lesson.id);

			if (lesson.addedInVersion > course.contentVersion) {
				ctx.addIssue({
					code: 'custom',
					path: ['syllabus', index, 'addedInVersion'],
					message: `Lesson "${lesson.id}" has addedInVersion (${lesson.addedInVersion}) greater than course contentVersion (${course.contentVersion}).`,
				});
			}
		});
	});

export type CourseLesson = z.infer<typeof courseLessonSchema>;
export type CoursePricing = z.infer<typeof coursePricingSchema>;
export type CourseMedia = z.infer<typeof courseMediaSchema>;
export type CourseFrontmatter = z.infer<typeof courseFrontmatterSchema>;
export type PublicCourseLesson = Omit<CourseLesson, 'videoRef'>;

/**
 * Strips protected `videoRef` fields before rendering syllabus items to visitors
 * who do not have active access to the course.
 */
export function toPublicSyllabus(syllabus: readonly CourseLesson[]): PublicCourseLesson[] {
	return syllabus.map(({ videoRef: _videoRef, ...publicFields }) => publicFields);
}

export function sumCourseDurationSeconds(syllabus: readonly Pick<CourseLesson, 'durationSec'>[]): number {
	let total = 0;
	for (const lesson of syllabus) {
		total += lesson.durationSec;
	}
	return total;
}

export type CourseUnlockReason =
	| 'free_price'
	| 'sales_target_reached'
	| 'time_window_elapsed'
	| 'locked_paid';

export interface CourseUnlockEvaluation {
	isFreeUnlocked: boolean;
	reason: CourseUnlockReason;
	paidSalesCount: number;
	unlockSalesTarget: number;
	remainingSalesToUnlock: number;
	freeAt: Date;
	remainingDaysToTimeUnlock: number;
}

/**
 * Pure deterministic unlock rule:
 * A course unlocks free for the entire community once `paidSalesCount >= unlockSalesTarget`
 * (default 69 sales) OR `now >= publishedAt + freeAfterDays` (default 90 days), whichever comes first.
 */
export function evaluateCourseUnlockStatus(params: {
	pricing: CoursePricing;
	publishedAt: Date;
	paidSalesCount: number;
	now?: Date;
}): CourseUnlockEvaluation {
	const now = params.now ?? new Date();
	const safeSalesCount = Math.max(0, Math.trunc(params.paidSalesCount));
	const { amountIdr, unlockSalesTarget, freeAfterDays } = params.pricing;

	const freeAt = new Date(params.publishedAt.getTime() + freeAfterDays * MS_PER_DAY);
	const remainingSalesToUnlock = Math.max(0, unlockSalesTarget - safeSalesCount);
	const remainingMs = Math.max(0, freeAt.getTime() - now.getTime());
	const remainingDaysToTimeUnlock = Math.ceil(remainingMs / MS_PER_DAY);

	if (amountIdr === 0) {
		return {
			isFreeUnlocked: true,
			reason: 'free_price',
			paidSalesCount: safeSalesCount,
			unlockSalesTarget,
			remainingSalesToUnlock: 0,
			freeAt,
			remainingDaysToTimeUnlock: 0,
		};
	}

	if (safeSalesCount >= unlockSalesTarget) {
		return {
			isFreeUnlocked: true,
			reason: 'sales_target_reached',
			paidSalesCount: safeSalesCount,
			unlockSalesTarget,
			remainingSalesToUnlock: 0,
			freeAt,
			remainingDaysToTimeUnlock,
		};
	}

	if (now.getTime() >= freeAt.getTime()) {
		return {
			isFreeUnlocked: true,
			reason: 'time_window_elapsed',
			paidSalesCount: safeSalesCount,
			unlockSalesTarget,
			remainingSalesToUnlock,
			freeAt,
			remainingDaysToTimeUnlock: 0,
		};
	}

	return {
		isFreeUnlocked: false,
		reason: 'locked_paid',
		paidSalesCount: safeSalesCount,
		unlockSalesTarget,
		remainingSalesToUnlock,
		freeAt,
		remainingDaysToTimeUnlock,
	};
}

/**
 * Deterministic Indonesian Rupiah formatter (`24404` -> `'Rp24.404'`).
 */
export function formatIdr(amountIdr: number): string {
	const rounded = Math.max(0, Math.trunc(amountIdr));
	const withDots = rounded.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
	return `Rp${withDots}`;
}

export function formatDurationSeconds(totalSeconds: number): string {
	const clamped = Math.max(0, Math.trunc(totalSeconds));
	const hours = Math.floor(clamped / 3600);
	const minutes = Math.floor((clamped % 3600) / 60);
	const seconds = clamped % 60;

	if (hours > 0) {
		return `${hours}h ${String(minutes).padStart(2, '0')}m`;
	}
	if (minutes > 0) {
		return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
	}
	return `${seconds}s`;
}
