import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { createDb } from '../../../../db/index';
import {
	handleOrderOrPaymentError,
	reconcileUserCourseOrderStatus,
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
			{ code: 'UNAUTHORIZED', message: 'Sign in required.' },
			401,
		);
	}

	const orderId = params.orderId?.trim() ?? '';
	if (!orderId) {
		return courseApiJsonResponse(
			{ code: 'MISSING_ORDER_ID', message: 'Order ID is required.' },
			400,
		);
	}

	try {
		const db = createDb(env.DB);
		const gateway = createPaymentGateway(env);
		const result = await reconcileUserCourseOrderStatus(db, {
			orderId,
			userId: viewer.id,
			gateway,
		});

		return courseApiJsonResponse({
			order: serializeCourseOrder(result.order),
			settledNow: result.settledNow,
		});
	} catch (error) {
		return handleOrderOrPaymentError(error);
	}
};
