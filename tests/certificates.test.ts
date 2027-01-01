import { describe, expect, it } from 'vitest';
import {
	evaluateCourseProgressAndCertificate,
	generateCertificateCode,
	isValidCertificateCode,
	normalizeCertificateCode,
} from '../src/lib/certificates';

describe('certificate codes & patchable lifetime certificate evaluation', () => {
	it('generates unambiguous FSK-XXXX-XXXX codes with zero modulo bias and normalizes casing', () => {
		const codes = new Set<string>();
		for (let i = 0; i < 50; i++) {
			const code = generateCertificateCode();
			expect(isValidCertificateCode(code)).toBe(true);
			expect(code).not.toMatch(/[01OI]/);
			codes.add(code);
		}
		expect(codes.size).toBe(50);

		expect(normalizeCertificateCode('  fsk-8x92-k4m7 ')).toBe('FSK-8X92-K4M7');
		expect(isValidCertificateCode('FSK-0000-1111')).toBe(false);
		expect(isValidCertificateCode('INVALID')).toBe(false);
	});

	it('tracks v1 completion, detects new v2 material on lifetime certificates, and signals ready_to_patch once watched', () => {
		const syllabusV1 = [
			{ id: '01-intro', title: 'Intro', addedInVersion: 1 },
			{ id: '02-deep-dive', title: 'Deep Dive', addedInVersion: 1 },
		];

		// Before finishing v1 (ignores orphaned removed lesson IDs)
		const partial = evaluateCourseProgressAndCertificate({
			syllabus: syllabusV1,
			courseContentVersion: 1,
			completedLessonIds: ['01-intro', 'deleted-legacy-lesson'],
			certificate: null,
		});
		expect(partial.completedLessonsCount).toBe(1);
		expect(partial.totalLessons).toBe(2);
		expect(partial.isAllCurrentLessonsCompleted).toBe(false);
		expect(partial.certificateStatus).toBe('not_issued');

		// Issued v1 certificate on v1 course -> up_to_date
		const certV1 = {
			code: 'FSK-2345-6789',
			issuedAt: new Date('2027-01-01T12:00:00.000Z'),
			certifiedVersion: 1,
			patchedAt: null,
		};
		const upToDate = evaluateCourseProgressAndCertificate({
			syllabus: syllabusV1,
			courseContentVersion: 1,
			completedLessonIds: ['01-intro', '02-deep-dive'],
			certificate: certV1,
		});
		expect(upToDate.isAllCurrentLessonsCompleted).toBe(true);
		expect(upToDate.certificateStatus).toBe('up_to_date');

		// Author adds v2 lesson (`03-bonus-v2`) and bumps `contentVersion: 2`
		const syllabusV2 = [
			...syllabusV1,
			{ id: '03-bonus-v2', title: 'Bonus v2 Material', addedInVersion: 2 },
		];

		const outdated = evaluateCourseProgressAndCertificate({
			syllabus: syllabusV2,
			courseContentVersion: 2,
			completedLessonIds: ['01-intro', '02-deep-dive'],
			certificate: certV1,
		});
		expect(outdated.certificateStatus).toBe('outdated_needs_lessons');
		expect(outdated.newLessonsSinceCertified.map((l) => l.id)).toEqual(['03-bonus-v2']);

		// Graduate watches `03-bonus-v2` -> now `ready_to_patch` to v2!
		const readyToPatch = evaluateCourseProgressAndCertificate({
			syllabus: syllabusV2,
			courseContentVersion: 2,
			completedLessonIds: ['01-intro', '02-deep-dive', '03-bonus-v2'],
			certificate: certV1,
		});
		expect(readyToPatch.isAllCurrentLessonsCompleted).toBe(true);
		expect(readyToPatch.certificateStatus).toBe('ready_to_patch');
	});
});
