import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { createDb } from '../../../../../db/index';
import { findCourse, requireUser } from '../../../../../lib/api';
import {
	courseApiJsonResponse,
	handleCourseActionError,
	patchCourseCertificate,
} from '../../../../../lib/course-progress';

export const POST: APIRoute = async (context) => {
	const user = requireUser(context.request, context.locals.user);
	if (user instanceof Response) return user;

	const entry = await findCourse(context.params.slug, user);
	if (entry instanceof Response) return entry;

	try {
		const db = createDb(env.DB);
		const patched = await patchCourseCertificate(db, {
			userId: user.id,
			courseSlug: entry.id,
			course: entry.data,
		});
		return courseApiJsonResponse({ certificate: patched });
	} catch (error) {
		return handleCourseActionError(error);
	}
};
