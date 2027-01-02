import { describe, expect, it, vi } from 'vitest';
import {
	computeMidtransSignature,
	MidtransQrisGateway,
	parseGrossAmountIdr,
	parseMidtransWibTimestamp,
} from '../src/lib/payments/midtrans';

describe('Midtrans Core API QRIS gateway', () => {
	it('creates a QRIS-only IDR charge against sandbox or production URLs and truncates 50-char item metadata', async () => {
		let capturedUrl = '';
		let capturedAuth = '';
		let capturedBody: Record<string, unknown> | null = null;

		const gateway = new MidtransQrisGateway({
			serverKey: 'SB-Mid-server-testKey123',
			isProduction: false,
			fetchImpl: async (input, init) => {
				capturedUrl = String(input);
				capturedAuth = new Headers(init?.headers).get('Authorization') ?? '';
				capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;

				return new Response(
					JSON.stringify({
						status_code: '201',
						status_message: 'QRIS transaction is created',
						transaction_id: 'mid-tx-001',
						order_id: 'FSK-ORD-100',
						gross_amount: '24404.00',
						currency: 'IDR',
						payment_type: 'qris',
						transaction_status: 'pending',
						qr_string: '00020101021226680016ID.CO.GOPAY.WWW...',
						expiry_time: '2027-01-01 19:30:00',
						actions: [
							{
								name: 'generate-qr-code',
								method: 'GET',
								url: 'https://api.sandbox.midtrans.com/v2/qris/mid-tx-001/qr-code',
							},
						],
					}),
					{ status: 201, headers: { 'Content-Type': 'application/json' } },
				);
			},
		});

		const result = await gateway.createQrisCharge({
			orderId: 'FSK-ORD-100',
			amountIdr: 24_404,
			itemId: 'astro-cloudflare-from-zero',
			itemName: 'Astro + Cloudflare Workers From Zero (1-Hour Crash Course)',
			customerName: 'Wahyu',
			customerEmail: 'wahyu@example.com',
		});

		expect(capturedUrl).toBe('https://api.sandbox.midtrans.com/v2/charge');
		expect(capturedAuth).toBe(`Basic ${btoa('SB-Mid-server-testKey123:')}`);
		expect(capturedBody).toMatchObject({
			payment_type: 'qris',
			transaction_details: {
				order_id: 'FSK-ORD-100',
				gross_amount: 24_404,
			},
		});
		const items = (capturedBody as unknown as { item_details: Array<{ name: string }> }).item_details;
		expect(items[0]!.name.length).toBeLessThanOrEqual(50);

		expect(result).toEqual({
			provider: 'midtrans',
			providerRef: 'mid-tx-001',
			qrString: '00020101021226680016ID.CO.GOPAY.WWW...',
			qrUrl: 'https://api.sandbox.midtrans.com/v2/qris/mid-tx-001/qr-code',
			expiresAt: new Date('2027-01-01T19:30:00+07:00'),
		});
	});

	it('verifies valid SHA-512 webhook signatures and rejects forged or tampered notifications', async () => {
		const serverKey = 'SB-Mid-server-secret999';
		const gateway = new MidtransQrisGateway({
			serverKey,
			isProduction: false,
		});

		const validSignature = await computeMidtransSignature({
			orderId: 'FSK-ORD-202',
			statusCode: '200',
			grossAmount: '24404.00',
			serverKey,
		});

		const verified = await gateway.verifyAndParseWebhook({
			transaction_id: 'mid-tx-202',
			order_id: 'FSK-ORD-202',
			status_code: '200',
			gross_amount: '24404.00',
			payment_type: 'qris',
			transaction_status: 'settlement',
			fraud_status: 'accept',
			settlement_time: '2027-01-01 18:55:10',
			signature_key: validSignature,
		});

		expect(verified).toEqual({
			provider: 'midtrans',
			orderId: 'FSK-ORD-202',
			providerRef: 'mid-tx-202',
			grossAmountIdr: 24_404,
			status: 'paid',
			paidAt: new Date('2027-01-01T18:55:10+07:00'),
		});

		// Tampered gross_amount or forged signature must fail with 401 INVALID_SIGNATURE
		await expect(
			gateway.verifyAndParseWebhook({
				order_id: 'FSK-ORD-202',
				status_code: '200',
				gross_amount: '1000.00',
				transaction_status: 'settlement',
				signature_key: validSignature,
			}),
		).rejects.toMatchObject({
			statusCode: 401,
			code: 'INVALID_SIGNATURE',
		});
	});

	it('invokes default globalThis.fetch with globalThis receiver (workerd Illegal invocation guard)', async () => {
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async function (
			this: unknown,
		) {
			if (this !== globalThis) {
				throw new TypeError('Illegal invocation');
			}
			return new Response(
				JSON.stringify({
					status_code: '201',
					transaction_id: 'mid-tx-workerd',
					order_id: 'TEST-FSK-ORD-1',
					gross_amount: '24404.00',
					payment_type: 'qris',
					transaction_status: 'pending',
					qr_string: '000201010212-WORKERD',
				}),
				{ status: 201, headers: { 'Content-Type': 'application/json' } },
			);
		});

		try {
			const gateway = new MidtransQrisGateway({
				serverKey: 'SB-Mid-server-workerdTest',
				isProduction: false,
			});

			const result = await gateway.createQrisCharge({
				orderId: 'TEST-FSK-ORD-1',
				amountIdr: 24_404,
				itemId: 'astro-cloudflare-from-zero',
				itemName: 'Test Course',
				customerName: 'Admin',
				customerEmail: 'admin@example.com',
			});

			expect(fetchSpy).toHaveBeenCalledTimes(1);
			expect(result.providerRef).toBe('mid-tx-workerd');
		} finally {
			fetchSpy.mockRestore();
		}
	});

	it('parses WIB timestamps (+07:00) and whole-Rupiah gross amounts safely', () => {
		expect(parseMidtransWibTimestamp('2027-01-01 12:00:00')?.toISOString()).toBe(
			'2027-01-01T05:00:00.000Z',
		);
		expect(parseGrossAmountIdr('24404.00')).toBe(24_404);
		expect(parseGrossAmountIdr('24404')).toBe(24_404);
		expect(() => parseGrossAmountIdr('24404.50')).toThrow(/Invalid IDR gross_amount/);
	});
});
