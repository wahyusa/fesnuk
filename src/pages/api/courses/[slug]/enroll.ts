import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { createDb } from '../../../../db/index';
import { findCourse, requireUser } from '../../../../lib/api';
import { isAdminUser } from '../../../../lib/badge-awards';
import {
	courseApiJsonResponse,
	enrollInUnlockedCourse,
	handleCourseActionError,
} from '../../../../lib/course-progress';

export const POST: APIRoute = async ({ request, params, locals }) => {
	const user = requireUser(request, locals.user, 'Sign in with GitHub first.');
	if (user instanceof Response) return user;

	const course = await findCourse(params.slug, user);
	if (course instanceof Response) return course;

	try {
		const result = await enrollInUnlockedCourse(createDb(env.DB), {
			userId: user.id,
			courseSlug: course.id,
			course: course.data,
			isAdmin: isAdminUser(user),
		});
		return courseApiJsonResponse(
			{ enrollment: result.enrollment, created: result.created },
			result.created ? 201 : 200,
		);
	} catch (error) {
		return handleCourseActionError(error);
	}
};
