import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { createDb } from '../../../db/index';
import {
	applyVerifiedPaymentEvent,
	handleOrderOrPaymentError,
} from '../../../lib/course-orders';
import { courseApiJsonResponse } from '../../../lib/course-progress';
import { createPaymentGateway } from '../../../lib/payments/index';

export const POST: APIRoute = async ({ request }) => {
	let payload: unknown;
	try {
		payload = await request.json();
	} catch {
		return courseApiJsonResponse(
			{ code: 'INVALID_JSON', message: 'Expected a JSON webhook payload.' },
			400,
		);
	}

	try {
		const gateway = createPaymentGateway(env);
		if (!gateway) {
			return courseApiJsonResponse(
				{
					code: 'PAYMENT_UNAVAILABLE',
					message: 'Payment gateway is not configured.',
				},
				503,
			);
		}

		const event = await gateway.verifyAndParseWebhook(payload);

		// Support Midtrans Dashboard "Test Notification URL" connectivity ping once signature passes
		if (event.orderId.startsWith('payment_notif_test_')) {
			return courseApiJsonResponse({
				ok: true,
				testNotification: true,
			});
		}

		const db = createDb(env.DB);
		const result = await applyVerifiedPaymentEvent(db, { event });

		return courseApiJsonResponse({
			ok: true,
			orderId: result.order.id,
			status: result.order.status,
			settledNow: result.settledNow,
		});
	} catch (error) {
		return handleOrderOrPaymentError(error);
	}
};
