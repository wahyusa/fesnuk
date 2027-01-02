import { getEntry } from 'astro:content';
import { isAdminUser } from './badge-awards';
import { assertSameOriginRequest, courseApiJsonResponse } from './course-progress';

/** Same-origin check, then signed-in check. Returns the user, or the error Response to send. */
export function requireUser(
	request: Request,
	user: App.Locals['user'],
	message = 'Sign in required.',
) {
	const originError = assertSameOriginRequest(request);
	if (originError) return originError;
	return user ?? courseApiJsonResponse({ code: 'UNAUTHORIZED', message }, 401);
}

/** Published course (admins also see drafts), or a 404 Response. */
export async function findCourse(slug: string | undefined, user: App.Locals['user']) {
	const entry = slug ? await getEntry('courses', slug) : undefined;
	if (!entry || (entry.data.status !== 'published' && !(user && isAdminUser(user)))) {
		return courseApiJsonResponse({ code: 'COURSE_NOT_FOUND', message: 'Course not found.' }, 404);
	}
	return entry;
}
