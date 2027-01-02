import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { computeMidtransSignature } from '../../src/lib/payments/midtrans';
import { POST } from '../../src/pages/api/webhooks/midtrans';
import { createMigratedMemoryD1, type MemoryD1Harness } from '../helpers/memory-d1';

const SERVER_KEY = 'SB-Mid-server-webhookRouteTest';

const callWebhook = (rawBody: string) =>
	POST({
		request: new Request('https://fesn.uk/api/webhooks/midtrans', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: rawBody,
		}),
	} as never);

describe('POST /api/webhooks/midtrans', () => {
	let harness: MemoryD1Harness;
	let previousDb: D1Database | undefined;
	let previousServerKey: string | undefined;
	let previousIsProduction: string | undefined;

	beforeEach(async () => {
		harness = await createMigratedMemoryD1();
		const mutableEnv = env as unknown as Record<string, unknown>;
		previousDb = mutableEnv.DB as D1Database | undefined;
		previousServerKey = mutableEnv.MIDTRANS_SERVER_KEY as string | undefined;
		previousIsProduction = mutableEnv.MIDTRANS_IS_PRODUCTION as string | undefined;

		mutableEnv.DB = harness.d1;
		mutableEnv.MIDTRANS_SERVER_KEY = SERVER_KEY;
		mutableEnv.MIDTRANS_IS_PRODUCTION = 'false';
	});

	afterEach(() => {
		const mutableEnv = env as unknown as Record<string, unknown>;
		if (previousDb === undefined) delete mutableEnv.DB;
		else mutableEnv.DB = previousDb;
		if (previousServerKey === undefined) delete mutableEnv.MIDTRANS_SERVER_KEY;
		else mutableEnv.MIDTRANS_SERVER_KEY = previousServerKey;
		if (previousIsProduction === undefined) delete mutableEnv.MIDTRANS_IS_PRODUCTION;
		else mutableEnv.MIDTRANS_IS_PRODUCTION = previousIsProduction;
		harness.close();
	});

	it('returns 400 INVALID_JSON on malformed JSON payloads', async () => {
		const res = await callWebhook('{not-valid-json');
		expect(res.status).toBe(400);
		expect(await res.json()).toMatchObject({ code: 'INVALID_JSON' });
	});

	it('returns 503 PAYMENT_UNAVAILABLE when MIDTRANS_SERVER_KEY is a placeholder', async () => {
		const mutableEnv = env as unknown as Record<string, unknown>;
		mutableEnv.MIDTRANS_SERVER_KEY = 'placeholder_midtrans_server_key';

		const res = await callWebhook(JSON.stringify({ order_id: 'any' }));
		expect(res.status).toBe(503);
		expect(await res.json()).toMatchObject({ code: 'PAYMENT_UNAVAILABLE' });
	});

	it('returns 401 INVALID_SIGNATURE on forged signature_key', async () => {
		const res = await callWebhook(
			JSON.stringify({
				order_id: 'TEST-FORGED',
				status_code: '200',
				gross_amount: '24404.00',
				transaction_status: 'settlement',
				signature_key: 'deadbeef',
			}),
		);
		expect(res.status).toBe(401);
		expect(await res.json()).toMatchObject({ code: 'INVALID_SIGNATURE' });
	});

	it('returns 200 OK for validly signed payment_notif_test_* ping', async () => {
		const orderId = 'payment_notif_test_123';
		const signature = await computeMidtransSignature({
			orderId,
			statusCode: '200',
			grossAmount: '24404.00',
			serverKey: SERVER_KEY,
		});

		const res = await callWebhook(
			JSON.stringify({
				order_id: orderId,
				status_code: '200',
				gross_amount: '24404.00',
				transaction_status: 'settlement',
				signature_key: signature,
			}),
		);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true, testNotification: true });
	});

	it('returns 200 OK ignoring validly signed unknown order_id pings from Midtrans Dashboard', async () => {
		const orderId = 'midtrans-dashboard-ping-999';
		const signature = await computeMidtransSignature({
			orderId,
			statusCode: '200',
			grossAmount: '24404.00',
			serverKey: SERVER_KEY,
		});

		const res = await callWebhook(
			JSON.stringify({
				order_id: orderId,
				status_code: '200',
				gross_amount: '24404.00',
				transaction_status: 'settlement',
				signature_key: signature,
			}),
		);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			ok: true,
			ignored: true,
			reason: 'order_not_found',
			orderId,
		});
	});
});
