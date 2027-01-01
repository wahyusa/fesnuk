import { describe, expect, it } from 'vitest';
import {
	courseFrontmatterSchema,
	DEFAULT_COURSE_PRICE_IDR,
	DEFAULT_FREE_AFTER_DAYS,
	DEFAULT_UNLOCK_SALES_TARGET,
	evaluateCourseUnlockStatus,
	formatDurationSeconds,
	formatIdr,
	sumCourseDurationSeconds,
	toPublicSyllabus,
} from '../src/lib/courses';

describe('course schema, syllabus redaction & 69-sales / 90-days unlock engine', () => {
	const baseRawCourse = {
		title: 'Astro + Cloudflare Workers in 1 Hour',
		description: 'Dummy 1-hour hands-on crash course.',
		status: 'published',
		publishedAt: '2027-01-01T00:00:00.000Z',
		syllabus: [
			{
				id: '01-intro',
				title: 'Overview & Setup',
				timestamp: '00:00',
				durationSec: 1800,
				videoRef: 'yt_private_ref_01',
			},
			{
				id: '02-d1-auth',
				title: 'D1 & Better Auth',
				timestamp: '30:00',
				durationSec: 1800,
				videoRef: 'yt_private_ref_02',
			},
		],
	};

	it('applies Rp24.404, 69 sales, and 90 days pricing defaults and strips private videoRef for public views', () => {
		const parsed = courseFrontmatterSchema.parse(baseRawCourse);

		expect(parsed.contentVersion).toBe(1);
		expect(parsed.pricing).toEqual({
			amountIdr: DEFAULT_COURSE_PRICE_IDR,
			unlockSalesTarget: DEFAULT_UNLOCK_SALES_TARGET,
			freeAfterDays: DEFAULT_FREE_AFTER_DAYS,
		});
		expect(sumCourseDurationSeconds(parsed.syllabus)).toBe(3600);
		expect(formatDurationSeconds(3600)).toBe('1h 00m');
		expect(formatIdr(parsed.pricing.amountIdr)).toBe('Rp24.404');

		const publicSyllabus = toPublicSyllabus(parsed.syllabus);
		expect(publicSyllabus).toHaveLength(2);
		expect(publicSyllabus[0]).not.toHaveProperty('videoRef');
		expect(publicSyllabus[0]?.id).toBe('01-intro');
	});

	it('rejects duplicate lesson IDs and lessons whose addedInVersion exceeds course contentVersion', () => {
		const duplicateLessonCourse = {
			...baseRawCourse,
			syllabus: [
				baseRawCourse.syllabus[0],
				{ ...baseRawCourse.syllabus[1], id: '01-intro' },
			],
		};
		expect(courseFrontmatterSchema.safeParse(duplicateLessonCourse).success).toBe(false);

		const unbumpedVersionCourse = {
			...baseRawCourse,
			contentVersion: 1,
			syllabus: [
				baseRawCourse.syllabus[0],
				{ ...baseRawCourse.syllabus[1], addedInVersion: 2 },
			],
		};
		expect(courseFrontmatterSchema.safeParse(unbumpedVersionCourse).success).toBe(false);
	});

	it('unlocks free at 69 paid sales OR after 90 days, whichever occurs first', () => {
		const publishedAt = new Date('2027-01-01T00:00:00.000Z');
		const pricing = {
			amountIdr: 24_404,
			unlockSalesTarget: 69,
			freeAfterDays: 90,
		};

		// Day 10, 68 sales -> still paid/locked (1 sale or 80 days remaining)
		const locked = evaluateCourseUnlockStatus({
			pricing,
			publishedAt,
			paidSalesCount: 68,
			now: new Date('2027-01-11T00:00:00.000Z'),
		});
		expect(locked.isFreeUnlocked).toBe(false);
		expect(locked.reason).toBe('locked_paid');
		expect(locked.remainingSalesToUnlock).toBe(1);
		expect(locked.remainingDaysToTimeUnlock).toBe(80);

		// Day 10, 69 sales -> unlocked free immediately by community sales!
		const unlockedBySales = evaluateCourseUnlockStatus({
			pricing,
			publishedAt,
			paidSalesCount: 69,
			now: new Date('2027-01-11T00:00:00.000Z'),
		});
		expect(unlockedBySales.isFreeUnlocked).toBe(true);
		expect(unlockedBySales.reason).toBe('sales_target_reached');
		expect(unlockedBySales.remainingSalesToUnlock).toBe(0);

		// Day 90, only 12 sales -> unlocked free automatically after 90 days!
		const unlockedByTime = evaluateCourseUnlockStatus({
			pricing,
			publishedAt,
			paidSalesCount: 12,
			now: new Date('2027-04-01T00:00:00.000Z'),
		});
		expect(unlockedByTime.isFreeUnlocked).toBe(true);
		expect(unlockedByTime.reason).toBe('time_window_elapsed');
		expect(unlockedByTime.remainingDaysToTimeUnlock).toBe(0);
	});
});
