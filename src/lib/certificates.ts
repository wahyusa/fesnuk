import type { CourseLesson } from './courses';

/**
 * Unambiguous uppercase alphanumeric alphabet (omits 0, O, 1, I) so public
 * certificate codes like `FSK-8X92-K4M7` are easy to read and share without typos.
 */
const CERT_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export const CERTIFICATE_CODE_REGEX = /^FSK-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/;

/**
 * Generates a cryptographically random public certificate verification code
 * (`FSK-XXXX-XXXX`, ~40 bits of entropy using Web Crypto `crypto.getRandomValues`).
 */
export function generateCertificateCode(): string {
	const randomBytes = crypto.getRandomValues(new Uint8Array(8));
	let chars = '';
	for (const byte of randomBytes) {
		// 32 characters in CERT_ALPHABET divides 256 evenly (zero modulo bias!)
		chars += CERT_ALPHABET[byte % CERT_ALPHABET.length]!;
	}
	return `FSK-${chars.slice(0, 4)}-${chars.slice(4, 8)}`;
}

export function normalizeCertificateCode(rawCode: string): string {
	return rawCode.trim().toUpperCase();
}

export function isValidCertificateCode(code: string): boolean {
	return CERTIFICATE_CODE_REGEX.test(code);
}

export interface StoredCertificateSnapshot {
	code: string;
	issuedAt: Date;
	certifiedVersion: number;
	patchedAt: Date | null;
}

export type CertificateLifecycleStatus =
	| 'not_issued'
	| 'up_to_date'
	| 'outdated_needs_lessons'
	| 'ready_to_patch';

export interface CourseProgressAndCertificateEvaluation<
	TLesson extends Pick<CourseLesson, 'id' | 'title' | 'addedInVersion'>,
> {
	totalLessons: number;
	completedLessonsCount: number;
	isAllCurrentLessonsCompleted: boolean;
	completedLessonIds: string[];
	pendingLessons: TLesson[];
	newLessonsSinceCertified: TLesson[];
	certificateStatus: CertificateLifecycleStatus;
}

/**
 * Evaluates a member's syllabus completion and lifetime certificate version state.
 *
 * - Certificates never expire or lose validity when new course lessons are added (`contentVersion` bumped).
 * - If `certificate.certifiedVersion < courseContentVersion`:
 *   - While uncompleted lessons remain -> `'outdated_needs_lessons'` (highlights new lessons to watch).
 *   - Once all current lessons are completed -> `'ready_to_patch'` (can upgrade `certifiedVersion` to latest).
 */
export function evaluateCourseProgressAndCertificate<
	TLesson extends Pick<CourseLesson, 'id' | 'title' | 'addedInVersion'>,
>(params: {
	syllabus: readonly TLesson[];
	courseContentVersion: number;
	completedLessonIds: Iterable<string>;
	certificate: StoredCertificateSnapshot | null;
}): CourseProgressAndCertificateEvaluation<TLesson> {
	const completedSet = new Set(params.completedLessonIds);
	const matchedCompletedIds: string[] = [];
	const pendingLessons: TLesson[] = [];

	for (const lesson of params.syllabus) {
		if (completedSet.has(lesson.id)) {
			matchedCompletedIds.push(lesson.id);
		} else {
			pendingLessons.push(lesson);
		}
	}

	const totalLessons = params.syllabus.length;
	const completedLessonsCount = matchedCompletedIds.length;
	const isAllCurrentLessonsCompleted =
		totalLessons > 0 && completedLessonsCount === totalLessons;

	const { certificate, courseContentVersion } = params;

	if (!certificate) {
		return {
			totalLessons,
			completedLessonsCount,
			isAllCurrentLessonsCompleted,
			completedLessonIds: matchedCompletedIds,
			pendingLessons,
			newLessonsSinceCertified: [],
			certificateStatus: 'not_issued',
		};
	}

	if (certificate.certifiedVersion >= courseContentVersion) {
		return {
			totalLessons,
			completedLessonsCount,
			isAllCurrentLessonsCompleted,
			completedLessonIds: matchedCompletedIds,
			pendingLessons,
			newLessonsSinceCertified: [],
			certificateStatus: 'up_to_date',
		};
	}

	const newLessonsSinceCertified = params.syllabus.filter(
		(lesson) =>
			lesson.addedInVersion > certificate.certifiedVersion ||
			!completedSet.has(lesson.id),
	);

	return {
		totalLessons,
		completedLessonsCount,
		isAllCurrentLessonsCompleted,
		completedLessonIds: matchedCompletedIds,
		pendingLessons,
		newLessonsSinceCertified,
		certificateStatus: isAllCurrentLessonsCompleted
			? 'ready_to_patch'
			: 'outdated_needs_lessons',
	};
}
