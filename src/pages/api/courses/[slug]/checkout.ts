import { getEntry } from 'astro:content';
import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { createDb } from '../../../../db/index';
import { isAdminUser } from '../../../../lib/badge-awards';
import {
	createOrReuseCourseQrisOrder,
	handleOrderOrPaymentError,
	serializeCourseOrder,
} from '../../../../lib/course-orders';
import {
	assertSameOriginRequest,
	courseApiJsonResponse,
} from '../../../../lib/course-progress';
import { createPaymentGateway } from '../../../../lib/payments/index';

export const POST: APIRoute = async ({ params, request, locals }) => {
	const originError = assertSameOriginRequest(request);
	if (originError) return originError;

	const viewer = locals.user;
	if (!viewer) {
		return courseApiJsonResponse(
			{
				code: 'UNAUTHORIZED',
				message: 'Sign in with GitHub before purchasing a course.',
			},
			401,
		);
	}

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return courseApiJsonResponse(
			{ code: 'INVALID_JSON', message: 'Expected a JSON request body.' },
			400,
		);
	}

	const acceptedTerms =
		Boolean(body && typeof body === 'object') &&
		(body as Record<string, unknown>).acceptedTerms === true;

	if (!acceptedTerms) {
		return courseApiJsonResponse(
			{
				code: 'TERMS_NOT_ACCEPTED',
				message:
					'Please agree to the Terms & Conditions and Refund Policy before generating your QRIS payment code.',
			},
			400,
		);
	}

	const slug = params.slug ?? '';
	const entry = slug ? await getEntry('courses', slug) : undefined;
	if (!entry || entry.data.status !== 'published') {
		return courseApiJsonResponse(
			{ code: 'COURSE_NOT_FOUND', message: 'Published course not found.' },
			404,
		);
	}

	try {
		const gateway = createPaymentGateway(env);
		if (!gateway) {
			return courseApiJsonResponse(
				{
					code: 'PAYMENT_UNAVAILABLE',
					message:
						'QRIS checkout is not enabled yet. Please try again shortly or contact support@fesn.uk.',
				},
				503,
			);
		}

		const db = createDb(env.DB);
		const result = await createOrReuseCourseQrisOrder(db, {
			userId: viewer.id,
			userName: viewer.name,
			userEmail: viewer.email,
			courseSlug: entry.id,
			course: entry.data,
			gateway,
			isAdmin: isAdminUser(viewer),
		});

		return courseApiJsonResponse(
			{
				order: serializeCourseOrder(result.order),
				created: result.created,
			},
			result.created ? 201 : 200,
		);
	} catch (error) {
		return handleOrderOrPaymentError(error);
	}
};
