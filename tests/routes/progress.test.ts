import { describe, expect, it } from 'vitest';
import { POST } from '../../src/pages/api/courses/[slug]/progress';

const call = (origin: string) =>
	POST({
		request: new Request('http://localhost/api', { method: 'POST', headers: { origin } }),
		params: { slug: 'x' },
		locals: { user: null },
	} as never);

describe('POST courses/[slug]/progress', () => {
	it('rejects a foreign origin', async () => {
		expect((await call('https://evil.example')).status).toBe(403);
	});
	it('rejects a signed-out visitor', async () => {
		expect((await call('http://localhost')).status).toBe(401);
	});
});
