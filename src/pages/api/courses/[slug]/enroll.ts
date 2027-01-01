import { getEntry } from 'astro:content';
import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { createDb } from '../../../../db/index';
import { isAdminUser } from '../../../../lib/badge-awards';
import {
	assertSameOriginRequest,
	courseApiJsonResponse,
	enrollInUnlockedCourse,
	handleCourseActionError,
} from '../../../../lib/course-progress';

export const POST: APIRoute = async (context) => {
	const csrfError = assertSameOriginRequest(context.request);
	if (csrfError) return csrfError;

	const user = context.locals.user;
	if (!user) {
		return courseApiJsonResponse(
			{ code: 'UNAUTHORIZED', message: 'Sign in with GitHub first.' },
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

	try {
		const db = createDb(env.DB);
		const result = await enrollInUnlockedCourse(db, {
			userId: user.id,
			courseSlug: entry.id,
			course: entry.data,
			isAdmin,
		});
		return courseApiJsonResponse(
			{
				enrollment: result.enrollment,
				created: result.created,
			},
			result.created ? 201 : 200,
		);
	} catch (error) {
		return handleCourseActionError(error);
	}
};
