import { describe, expect, it } from 'vitest';
import { POST } from '../../src/pages/api/courses/[slug]/enroll';

const url = 'http://localhost/api/courses/x/enroll';
const call = (origin: string | null, user: unknown = null) =>
	POST({
		request: new Request(url, { method: 'POST', headers: origin ? { origin } : {} }),
		params: { slug: 'x' },
		locals: { user },
	} as never);

describe('POST enroll', () => {
	it('rejects a foreign origin', async () => {
		expect((await call('https://evil.example')).status).toBe(403);
	});
	it('rejects a signed-out visitor', async () => {
		expect((await call('http://localhost')).status).toBe(401);
	});
	it('returns 404 for an unknown course', async () => {
		expect((await call('http://localhost', { id: 'u1', role: 'user' })).status).toBe(404);
	});
});
