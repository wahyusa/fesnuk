import { resolveMidtransConfig } from '../env';
import { MidtransQrisGateway } from './midtrans';
import type { PaymentGateway } from './types';

export * from './midtrans';
export * from './types';

/**
 * Single factory swap-point for the active QRIS payment provider.
 * Returns `null` when payment credentials are still unconfigured placeholders.
 */
export function createPaymentGateway(
	runtimeEnv: Env,
	options?: { fetchImpl?: typeof fetch },
): PaymentGateway | null {
	const midtrans = resolveMidtransConfig(runtimeEnv);
	if (!midtrans) {
		return null;
	}

	return new MidtransQrisGateway({
		serverKey: midtrans.serverKey,
		isProduction: midtrans.isProduction,
		fetchImpl: options?.fetchImpl,
	});
}
