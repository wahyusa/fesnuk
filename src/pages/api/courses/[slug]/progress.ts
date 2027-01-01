import { getEntry } from 'astro:content';
import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { createDb } from '../../../../db/index';
import { isAdminUser } from '../../../../lib/badge-awards';
import {
	assertSameOriginRequest,
	courseApiJsonResponse,
	handleCourseActionError,
	setLessonCompletion,
} from '../../../../lib/course-progress';

export const POST: APIRoute = async (context) => {
	const csrfError = assertSameOriginRequest(context.request);
	if (csrfError) return csrfError;

	const user = context.locals.user;
	if (!user) {
		return courseApiJsonResponse(
			{ code: 'UNAUTHORIZED', message: 'Sign in required.' },
			401,
		);
	}

	const slug = context.params.slug ?? '';
	const entry = slug ? await getEntry('courses', slug) : undefined;
	const isAdmin = isAdminUser(user);

	if (!entry || (entry.data.status !== 'published' && !isAdmin)) {
		return courseApiJsonResponse(
			{ code: 'COURSE_NOT_FOUND', message: 'Course not found.' },
			404,
		);
	}

	let body: unknown;
	try {
		body = await context.request.json();
	} catch {
		return courseApiJsonResponse(
			{ code: 'INVALID_JSON', message: 'Invalid JSON request body.' },
			400,
		);
	}

	const lessonId =
		typeof body === 'object' &&
		body !== null &&
		'lessonId' in body &&
		typeof (body as { lessonId?: unknown }).lessonId === 'string'
			? (body as { lessonId: string }).lessonId.trim()
			: '';
	const completed =
		typeof body === 'object' &&
		body !== null &&
		'completed' in body &&
		typeof (body as { completed?: unknown }).completed === 'boolean'
			? (body as { completed: boolean }).completed
			: null;

	if (!lessonId || completed === null) {
		return courseApiJsonResponse(
			{
				code: 'INVALID_INPUT',
				message: 'Provide both string `lessonId` and boolean `completed`.',
			},
			400,
		);
	}

	try {
		const db = createDb(env.DB);
		const state = await setLessonCompletion(db, {
			userId: user.id,
			courseSlug: entry.id,
			course: entry.data,
			lessonId,
			completed,
		});
		return courseApiJsonResponse({
			completedLessonIds: state.completedLessonIds,
			certificate: state.certificate,
			evaluation: state.evaluation,
		});
	} catch (error) {
		return handleCourseActionError(error);
	}
};
