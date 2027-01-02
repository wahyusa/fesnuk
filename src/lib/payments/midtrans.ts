import {
	type CreateQrisChargeInput,
	type NormalizedPaymentStatus,
	type PaymentGateway,
	PaymentGatewayError,
	type QrisChargeResult,
	type VerifiedPaymentEvent,
} from './types';

const MIDTRANS_SANDBOX_BASE_URL = 'https://api.sandbox.midtrans.com';
const MIDTRANS_PRODUCTION_BASE_URL = 'https://api.midtrans.com';
const MIDTRANS_MAX_FIELD_LEN = 50;

export interface MidtransQrisGatewayOptions {
	serverKey: string;
	isProduction: boolean;
	fetchImpl?: typeof fetch;
}

interface MidtransAction {
	name?: unknown;
	method?: unknown;
	url?: unknown;
}

function bytesToHex(bytes: Uint8Array): string {
	let hex = '';
	for (let i = 0; i < bytes.length; i++) {
		hex += bytes[i]!.toString(16).padStart(2, '0');
	}
	return hex;
}

/**
 * Constant-time ASCII hex comparison to prevent timing side-channel leaks on webhook signatures.
 */
export function timingSafeEqualHex(expectedHex: string, actualHex: string): boolean {
	if (expectedHex.length !== actualHex.length || expectedHex.length === 0) {
		return false;
	}
	let diff = 0;
	for (let i = 0; i < expectedHex.length; i++) {
		diff |= expectedHex.charCodeAt(i) ^ actualHex.charCodeAt(i);
	}
	return diff === 0;
}

/**
 * Computes Midtrans SHA-512 notification signature:
 * `SHA512(order_id + status_code + gross_amount + server_key)` in lowercase hex.
 */
export async function computeMidtransSignature(params: {
	orderId: string;
	statusCode: string;
	grossAmount: string;
	serverKey: string;
}): Promise<string> {
	const raw = `${params.orderId}${params.statusCode}${params.grossAmount}${params.serverKey}`;
	const digest = await crypto.subtle.digest(
		'SHA-512',
		new TextEncoder().encode(raw),
	);
	return bytesToHex(new Uint8Array(digest));
}

/**
 * Parses Midtrans timestamps (`"YYYY-MM-DD HH:mm:ss"` in WIB / UTC+7, or ISO 8601).
 */
export function parseMidtransWibTimestamp(
	raw: unknown,
): Date | null {
	if (typeof raw !== 'string') return null;
	const trimmed = raw.trim();
	if (!trimmed) return null;

	const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)
		? `${trimmed.replace(' ', 'T')}+07:00`
		: trimmed;

	const parsed = new Date(normalized);
	return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Parses Midtrans `gross_amount` strings (such as `"24404.00"` or `"24404"`) into an exact integer IDR amount.
 */
export function parseGrossAmountIdr(raw: unknown): number {
	const str = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
	if (!/^\d+(?:\.0+)?$/.test(str)) {
		throw new PaymentGatewayError(
			400,
			'INVALID_GROSS_AMOUNT',
			`Invalid IDR gross_amount "${String(raw)}": expected whole Rupiah amount.`,
		);
	}
	const amount = Number.parseInt(str.split('.')[0]!, 10);
	if (!Number.isSafeInteger(amount) || amount <= 0) {
		throw new PaymentGatewayError(
			400,
			'INVALID_GROSS_AMOUNT',
			`Invalid IDR gross_amount "${String(raw)}".`,
		);
	}
	return amount;
}

export function mapMidtransTransactionStatus(
	transactionStatus: string,
	fraudStatus?: string | null,
): NormalizedPaymentStatus {
	const normalizedTx = transactionStatus.trim().toLowerCase();
	const normalizedFraud = fraudStatus?.trim().toLowerCase() ?? null;

	switch (normalizedTx) {
		case 'settlement':
			if (normalizedFraud === 'deny') return 'failed';
			if (normalizedFraud === 'challenge') return 'pending';
			return 'paid';
		case 'capture':
			if (!normalizedFraud || normalizedFraud === 'accept') return 'paid';
			if (normalizedFraud === 'challenge') return 'pending';
			return 'failed';
		case 'pending':
			return 'pending';
		case 'refund':
			return 'refunded';
		case 'partial_refund':
			return 'partially_refunded';
		case 'expire':
			return 'expired';
		case 'cancel':
		case 'deny':
		case 'failure':
			return 'failed';
		default:
			throw new PaymentGatewayError(
				400,
				'UNKNOWN_PAYMENT_STATUS',
				`Unrecognized Midtrans transaction_status "${transactionStatus}".`,
			);
	}
}

function extractQrCodeActionUrl(actions: unknown): string | null {
	if (!Array.isArray(actions)) return null;

	let fallbackUrl: string | null = null;
	for (const entry of actions as MidtransAction[]) {
		if (!entry || typeof entry !== 'object') continue;
		const name = typeof entry.name === 'string' ? entry.name.trim().toLowerCase() : '';
		const url = typeof entry.url === 'string' ? entry.url.trim() : '';
		if (!url || !url.startsWith('https://')) continue;

		if (name === 'generate-qr-code-v2') {
			return url;
		}
		if (name === 'generate-qr-code') {
			fallbackUrl = url;
		}
	}
	return fallbackUrl;
}

export class MidtransQrisGateway implements PaymentGateway {
	readonly provider = 'midtrans';
	readonly isSandbox: boolean;
	private readonly serverKey: string;
	private readonly baseUrl: string;
	private readonly fetchImpl: typeof fetch;

	constructor(options: MidtransQrisGatewayOptions) {
		this.serverKey = options.serverKey.trim();
		if (!this.serverKey) {
			throw new Error('MidtransQrisGateway requires a non-empty serverKey.');
		}
		this.isSandbox = !options.isProduction;
		this.baseUrl = options.isProduction
			? MIDTRANS_PRODUCTION_BASE_URL
			: MIDTRANS_SANDBOX_BASE_URL;
		// Wrap default `fetch` so `workerd` receives `globalThis` (not the gateway instance) as `this`.
		this.fetchImpl =
			options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
	}

	private buildAuthHeader(): string {
		return `Basic ${btoa(`${this.serverKey}:`)}`;
	}

	async createQrisCharge(input: CreateQrisChargeInput): Promise<QrisChargeResult> {
		if (!Number.isInteger(input.amountIdr) || input.amountIdr <= 0) {
			throw new PaymentGatewayError(
				400,
				'INVALID_AMOUNT_IDR',
				'QRIS transaction amount must be a positive integer in IDR.',
			);
		}

		const payload = {
			payment_type: 'qris',
			transaction_details: {
				order_id: input.orderId.slice(0, MIDTRANS_MAX_FIELD_LEN),
				gross_amount: input.amountIdr,
			},
			item_details: [
				{
					id: input.itemId.slice(0, MIDTRANS_MAX_FIELD_LEN),
					price: input.amountIdr,
					quantity: 1,
					name: input.itemName.slice(0, MIDTRANS_MAX_FIELD_LEN),
				},
			],
			customer_details: {
				first_name:
					input.customerName.trim().slice(0, MIDTRANS_MAX_FIELD_LEN) || 'Member',
				email: input.customerEmail.trim(),
			},
		};

		const response = await this.fetchImpl(`${this.baseUrl}/v2/charge`, {
			method: 'POST',
			headers: {
				Accept: 'application/json',
				'Content-Type': 'application/json',
				Authorization: this.buildAuthHeader(),
			},
			body: JSON.stringify(payload),
		});

		const data = (await response.json().catch(() => null)) as Record<
			string,
			unknown
		> | null;

		const statusCode = data && typeof data.status_code !== 'undefined'
			? String(data.status_code)
			: String(response.status);

		if (!response.ok || statusCode !== '201' || !data) {
			const providerMessage =
				data && typeof data.status_message === 'string'
					? data.status_message
					: `HTTP ${response.status}`;
			throw new PaymentGatewayError(
				502,
				'MIDTRANS_CHARGE_FAILED',
				`Midtrans QRIS charge failed (${statusCode}): ${providerMessage}`,
			);
		}

		const providerRef =
			typeof data.transaction_id === 'string' && data.transaction_id.trim()
				? data.transaction_id.trim()
				: '';
		const qrString =
			typeof data.qr_string === 'string' && data.qr_string.trim()
				? data.qr_string.trim()
				: null;
		const qrUrl = extractQrCodeActionUrl(data.actions);

		if (!providerRef || (!qrUrl && !qrString)) {
			throw new PaymentGatewayError(
				502,
				'MIDTRANS_INVALID_QRIS_RESPONSE',
				'Midtrans QRIS response did not include a transaction_id and QR code payload.',
			);
		}

		return {
			provider: this.provider,
			providerRef,
			qrString,
			qrUrl,
			expiresAt: parseMidtransWibTimestamp(data.expiry_time),
		};
	}

	async getOrderStatus(orderId: string): Promise<VerifiedPaymentEvent> {
		const response = await this.fetchImpl(
			`${this.baseUrl}/v2/${encodeURIComponent(orderId)}/status`,
			{
				method: 'GET',
				headers: {
					Accept: 'application/json',
					Authorization: this.buildAuthHeader(),
				},
			},
		);

		const data = (await response.json().catch(() => null)) as Record<
			string,
			unknown
		> | null;

		const statusCode =
			data && typeof data.status_code !== 'undefined'
				? String(data.status_code)
				: String(response.status);

		if (response.status === 404 || statusCode === '404') {
			throw new PaymentGatewayError(
				404,
				'PROVIDER_ORDER_NOT_FOUND',
				`Order "${orderId}" was not found on Midtrans.`,
			);
		}

		if (!response.ok || !data || typeof data.transaction_status !== 'string') {
			const providerMessage =
				data && typeof data.status_message === 'string'
					? data.status_message
					: `HTTP ${response.status}`;
			throw new PaymentGatewayError(
				502,
				'MIDTRANS_STATUS_FAILED',
				`Midtrans status lookup failed (${statusCode}): ${providerMessage}`,
			);
		}

		const status = mapMidtransTransactionStatus(
			data.transaction_status,
			typeof data.fraud_status === 'string' ? data.fraud_status : null,
		);
		const grossAmountIdr = parseGrossAmountIdr(data.gross_amount);
		const providerRef =
			typeof data.transaction_id === 'string' && data.transaction_id.trim()
				? data.transaction_id.trim()
				: null;
		const paidAt =
			status === 'paid'
				? (parseMidtransWibTimestamp(data.settlement_time) ??
					parseMidtransWibTimestamp(data.transaction_time) ??
					new Date())
				: null;

		return {
			provider: this.provider,
			orderId:
				typeof data.order_id === 'string' && data.order_id.trim()
					? data.order_id.trim()
					: orderId,
			providerRef,
			grossAmountIdr,
			status,
			paidAt,
		};
	}

	async verifyAndParseWebhook(payload: unknown): Promise<VerifiedPaymentEvent> {
		if (!payload || typeof payload !== 'object') {
			throw new PaymentGatewayError(
				400,
				'INVALID_WEBHOOK_PAYLOAD',
				'Expected a JSON object webhook notification payload.',
			);
		}

		const record = payload as Record<string, unknown>;
		const orderId = typeof record.order_id === 'string' ? record.order_id.trim() : '';
		const statusCode =
			typeof record.status_code === 'string'
				? record.status_code.trim()
				: typeof record.status_code === 'number'
					? String(record.status_code)
					: '';
		const grossAmount =
			typeof record.gross_amount === 'string'
				? record.gross_amount.trim()
				: typeof record.gross_amount === 'number'
					? String(record.gross_amount)
					: '';
		const signatureKey =
			typeof record.signature_key === 'string'
				? record.signature_key.trim().toLowerCase()
				: '';
		const transactionStatus =
			typeof record.transaction_status === 'string'
				? record.transaction_status.trim()
				: '';

		if (!orderId || !statusCode || !grossAmount || !signatureKey || !transactionStatus) {
			throw new PaymentGatewayError(
				400,
				'MISSING_WEBHOOK_FIELDS',
				'Midtrans notification is missing required signature or transaction fields.',
			);
		}

		const expectedSignature = await computeMidtransSignature({
			orderId,
			statusCode,
			grossAmount,
			serverKey: this.serverKey,
		});

		if (!timingSafeEqualHex(expectedSignature, signatureKey)) {
			throw new PaymentGatewayError(
				401,
				'INVALID_SIGNATURE',
				'Invalid Midtrans webhook signature.',
			);
		}

		const status = mapMidtransTransactionStatus(
			transactionStatus,
			typeof record.fraud_status === 'string' ? record.fraud_status : null,
		);
		const grossAmountIdr = parseGrossAmountIdr(grossAmount);
		const providerRef =
			typeof record.transaction_id === 'string' && record.transaction_id.trim()
				? record.transaction_id.trim()
				: null;
		const paidAt =
			status === 'paid'
				? (parseMidtransWibTimestamp(record.settlement_time) ??
					parseMidtransWibTimestamp(record.transaction_time) ??
					new Date())
				: null;

		return {
			provider: this.provider,
			orderId,
			providerRef,
			grossAmountIdr,
			status,
			paidAt,
		};
	}
}
