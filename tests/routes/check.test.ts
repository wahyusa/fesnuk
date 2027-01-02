import { describe, expect, it } from 'vitest';
import { POST } from '../../src/pages/api/orders/[orderId]/check';

const call = (origin: string) =>
	POST({
		request: new Request('http://localhost/api', { method: 'POST', headers: { origin } }),
		params: { orderId: 'x' },
		locals: { user: null },
	} as never);

describe('POST orders/[orderId]/check', () => {
	it('rejects a foreign origin', async () => {
		expect((await call('https://evil.example')).status).toBe(403);
	});
	it('rejects a signed-out visitor', async () => {
		expect((await call('http://localhost')).status).toBe(401);
	});
});
