export type NormalizedPaymentStatus = 'pending' | 'paid' | 'expired' | 'failed' | 'refunded' | 'partially_refunded';

export class PaymentGatewayError extends Error {
	readonly statusCode: number;
	readonly code: string;

	constructor(statusCode: number, code: string, message: string) {
		super(message);
		this.name = 'PaymentGatewayError';
		this.statusCode = statusCode;
		this.code = code;
	}
}

export interface CreateQrisChargeInput {
	orderId: string;
	amountIdr: number;
	itemId: string;
	itemName: string;
	customerName: string;
	customerEmail: string;
}

export interface QrisChargeResult {
	provider: string;
	providerRef: string;
	qrString: string | null;
	qrUrl: string | null;
	expiresAt: Date | null;
}

export interface VerifiedPaymentEvent {
	provider: string;
	orderId: string;
	providerRef: string | null;
	grossAmountIdr: number;
	status: NormalizedPaymentStatus;
	paidAt: Date | null;
}

/**
 * Provider-agnostic QRIS payment gateway contract (all amounts in integer IDR).
 * Allows swapping payment providers without changing order persistence, courses, or UI.
 */
export interface PaymentGateway {
	readonly provider: string;
	readonly isSandbox: boolean;
	createQrisCharge(input: CreateQrisChargeInput): Promise<QrisChargeResult>;
	getOrderStatus(orderId: string): Promise<VerifiedPaymentEvent>;
	verifyAndParseWebhook(payload: unknown): Promise<VerifiedPaymentEvent>;
}
