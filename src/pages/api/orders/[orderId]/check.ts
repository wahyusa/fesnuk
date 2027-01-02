import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { createDb } from '../../../../db/index';
import { requireUser } from '../../../../lib/api';
import {
	handleOrderOrPaymentError,
	reconcileUserCourseOrderStatus,
	serializeCourseOrder,
} from '../../../../lib/course-orders';
import {
	courseApiJsonResponse,
} from '../../../../lib/course-progress';
import { createPaymentGateway } from '../../../../lib/payments/index';

export const POST: APIRoute = async ({ params, request, locals }) => {
	const viewer = requireUser(request, locals.user);
	if (viewer instanceof Response) return viewer;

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
