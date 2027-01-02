import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, schema } from '../src/db/index';
import { createAuth } from '../src/lib/auth';
import {
	assertSameOriginRequest,
	CourseActionError,
	enrollInUnlockedCourse,
	getPublicCertificateByCode,
	getViewerCourseLearningState,
	listPublicUserCertificates,
	patchCourseCertificate,
	setLessonCompletion,
} from '../src/lib/course-progress';
import { getCourseDetailStats } from '../src/lib/course-stats';
import type { CourseFrontmatter } from '../src/lib/courses';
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
	} as Env;
}

const dummyCourseV1: Pick<
	CourseFrontmatter,
	'pricing' | 'publishedAt' | 'contentVersion' | 'syllabus'
> = {
	publishedAt: new Date('2027-01-01T00:00:00.000Z'),
	contentVersion: 1,
	pricing: {
		amountIdr: 24_404,
		unlockSalesTarget: 2, // small threshold for concise sales-unlock test
		freeAfterDays: 90,
	},
	syllabus: [
		{
			id: '01-setup',
			title: 'Setup',
			timestamp: '00:00',
			durationSec: 1800,
			addedInVersion: 1,
		},
		{
			id: '02-deploy',
			title: 'Deploy',
			timestamp: '30:00',
			durationSec: 1800,
			addedInVersion: 1,
		},
	],
};

describe('Course enrollment, lesson progress & patchable lifetime certificates D1 integration', () => {
	let harness: MemoryD1Harness;

	beforeEach(async () => {
		harness = await createMigratedMemoryD1();
	});

	afterEach(() => {
		harness.close();
	});

	it('blocks free enrollment on locked paid courses for regular members, allows admin preview, and opens to all once unlocked', async () => {
		const auth = createAuth(buildRuntimeEnv(harness.d1));
		const ctx = await auth.$context;
		const db = createDb(harness.d1);

		const adminUser = await ctx.internalAdapter.createUser({
			name: 'Admin',
			email: 'admin@example.com',
			emailVerified: true,
			username: 'wahyusa',
		}, { method: 'email-password' });
		const member = await ctx.internalAdapter.createUser({
			name: 'Member',
			email: 'member@example.com',
			emailVerified: true,
			username: 'member',
		}, { method: 'email-password' });

		const courseSlug = 'astro-cloudflare-from-zero';
		const dayOne = new Date('2027-01-02T00:00:00.000Z');

		// Regular member cannot free-enroll before 2 sales or 90 days
		await expect(
			enrollInUnlockedCourse(db, {
				userId: member.id,
				courseSlug,
				course: dummyCourseV1,
				isAdmin: false,
				now: dayOne,
			}),
		).rejects.toMatchObject({
			statusCode: 403,
			code: 'COURSE_LOCKED_PAID',
		} satisfies Partial<CourseActionError>);

		// Admin can enroll for preview testing even while course is locked
		const adminEnroll = await enrollInUnlockedCourse(db, {
			userId: adminUser.id,
			courseSlug,
			course: dummyCourseV1,
			isAdmin: true,
			now: dayOne,
		});
		expect(adminEnroll.created).toBe(true);
		expect(adminEnroll.enrollment.source).toBe('admin');

		// Once 90 days pass (or sales reach target), regular member enrolls free (`time_unlocked`)
		const after90Days = new Date('2027-04-05T00:00:00.000Z');
		const memberEnroll = await enrollInUnlockedCourse(db, {
			userId: member.id,
			courseSlug,
			course: dummyCourseV1,
			isAdmin: false,
			now: after90Days,
		});
		expect(memberEnroll.created).toBe(true);
		expect(memberEnroll.enrollment.source).toBe('time_unlocked');

		// Repeat call is idempotent
		const repeatEnroll = await enrollInUnlockedCourse(db, {
			userId: member.id,
			courseSlug,
			course: dummyCourseV1,
			now: after90Days,
		});
		expect(repeatEnroll.created).toBe(false);
		expect(repeatEnroll.enrollment.id).toBe(memberEnroll.enrollment.id);
	});

	it('tracks lesson completion, auto-issues lifetime v1 certificate, preserves validity on v2 expansion, and patches to v2 once new material is watched', async () => {
		const auth = createAuth(buildRuntimeEnv(harness.d1));
		const ctx = await auth.$context;
		const db = createDb(harness.d1);

		const learner = await ctx.internalAdapter.createUser({
			name: 'Ada Lovelace',
			email: 'ada-private@example.com',
			emailVerified: true,
			username: 'adalovelace',
			displayUsername: 'AdaLovelace',
		}, { method: 'email-password' });

		const courseSlug = 'astro-cloudflare-from-zero';

		// Recording progress before enrolling is rejected (403)
		await expect(
			setLessonCompletion(db, {
				userId: learner.id,
				courseSlug,
				course: dummyCourseV1,
				lessonId: '01-setup',
				completed: true,
			}),
		).rejects.toMatchObject({ statusCode: 403, code: 'NOT_ENROLLED' });

		// Simulate paid enrollment
		await db.insert(schema.courseEnrollment).values({
			id: 'enr_ada',
			userId: learner.id,
			courseSlug,
			source: 'purchased',
			enrolledAt: new Date('2027-01-01T08:00:00.000Z'),
		});

		// Unknown lesson ID is rejected (400)
		await expect(
			setLessonCompletion(db, {
				userId: learner.id,
				courseSlug,
				course: dummyCourseV1,
				lessonId: '99-fake-lesson',
				completed: true,
			}),
		).rejects.toMatchObject({ statusCode: 400, code: 'UNKNOWN_LESSON' });

		// Complete lesson 1 of 2 -> no certificate yet
		const step1 = await setLessonCompletion(db, {
			userId: learner.id,
			courseSlug,
			course: dummyCourseV1,
			lessonId: '01-setup',
			completed: true,
			now: new Date('2027-01-01T08:30:00.000Z'),
		});
		expect(step1.certificate).toBeNull();
		expect(step1.evaluation.completedLessonsCount).toBe(1);

		// Complete lesson 2 of 2 -> marks enrollment completedAt + issues lifetime v1 certificate!
		const gradDate = new Date('2027-01-01T09:00:00.000Z');
		const step2 = await setLessonCompletion(db, {
			userId: learner.id,
			courseSlug,
			course: dummyCourseV1,
			lessonId: '02-deploy',
			completed: true,
			now: gradDate,
		});
		expect(step2.certificate).not.toBeNull();
		expect(step2.certificate?.certifiedVersion).toBe(1);
		expect(step2.certificate?.patchedAt).toBeNull();
		expect(step2.evaluation.certificateStatus).toBe('up_to_date');

		// Finished members count on course stats is now 1
		const statsAfterGrad = await getCourseDetailStats(db, { courseSlug });
		expect(statsAfterGrad.completedCount).toBe(1);

		// Public certificate lookup works case-insensitively and never exposes `email`
		const certCode = step2.certificate!.code;
		const publicCert = await getPublicCertificateByCode(db, certCode.toLowerCase());
		expect(publicCert).not.toBeNull();
		expect(publicCert?.recipient.username).toBe('adalovelace');
		expect(publicCert?.recipient).not.toHaveProperty('email');
		expect(await listPublicUserCertificates(db, learner.id)).toHaveLength(1);

		// --- Author adds new v2 lesson (`03-workers-observability`) ---
		const dummyCourseV2 = {
			...dummyCourseV1,
			contentVersion: 2,
			syllabus: [
				...dummyCourseV1.syllabus,
				{
					id: '03-workers-observability',
					title: 'Workers Logs & Traces',
					timestamp: '01:00:00',
					durationSec: 600,
					addedInVersion: 2,
				},
			],
		};

		// Certificate remains valid on v1, while learning state flags new v2 lesson to watch
		const v2StateBefore = await getViewerCourseLearningState(db, {
			userId: learner.id,
			courseSlug,
			course: dummyCourseV2,
		});
		expect(v2StateBefore.certificate?.certifiedVersion).toBe(1);
		expect(v2StateBefore.evaluation.certificateStatus).toBe('outdated_needs_lessons');
		expect(v2StateBefore.evaluation.newLessonsSinceCertified.map((l) => l.id)).toEqual([
			'03-workers-observability',
		]);

		// Attempting to patch certificate before completing the new v2 lesson fails (400)
		await expect(
			patchCourseCertificate(db, {
				userId: learner.id,
				courseSlug,
				course: dummyCourseV2,
			}),
		).rejects.toMatchObject({ statusCode: 400, code: 'INCOMPLETE_NEW_MATERIAL' });

		// Learner finishes the new v2 lesson -> status becomes `ready_to_patch`
		const afterWatchingV2 = await setLessonCompletion(db, {
			userId: learner.id,
			courseSlug,
			course: dummyCourseV2,
			lessonId: '03-workers-observability',
			completed: true,
			now: new Date('2027-02-01T10:00:00.000Z'),
		});
		expect(afterWatchingV2.evaluation.certificateStatus).toBe('ready_to_patch');

		// Patch certificate to v2 -> upgrades certifiedVersion to 2, sets patchedAt, preserves original issuedAt!
		const patchDate = new Date('2027-02-01T10:05:00.000Z');
		const patched = await patchCourseCertificate(db, {
			userId: learner.id,
			courseSlug,
			course: dummyCourseV2,
			now: patchDate,
		});
		expect(patched.code).toBe(certCode);
		expect(patched.certifiedVersion).toBe(2);
		expect(patched.issuedAt.getTime()).toBe(gradDate.getTime());
		expect(patched.patchedAt?.getTime()).toBe(patchDate.getTime());

		// Unchecking a lesson later never deletes a lifetime certificate
		const afterUncheck = await setLessonCompletion(db, {
			userId: learner.id,
			courseSlug,
			course: dummyCourseV2,
			lessonId: '01-setup',
			completed: false,
		});
		expect(afterUncheck.certificate?.code).toBe(certCode);
	});

	it('enforces same-origin CSRF checks on course mutation requests', () => {
		const crossSite = assertSameOriginRequest(
			new Request('https://fesn.uk/api/courses/demo/enroll', {
				method: 'POST',
				headers: { origin: 'https://attacker.example' },
			}),
		);
		expect(crossSite?.status).toBe(403);

		const sameSite = assertSameOriginRequest(
			new Request('https://fesn.uk/api/courses/demo/enroll', {
				method: 'POST',
				headers: { origin: 'https://fesn.uk' },
			}),
		);
		expect(sameSite).toBeNull();
	});
});
