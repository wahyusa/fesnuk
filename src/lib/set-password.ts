import { APIError } from 'better-auth';
import type { Auth } from './auth';

function jsonResponse(body: Record<string, unknown>, status: number): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			'Content-Type': 'application/json',
			'Cache-Control': 'no-store',
		},
	});
}

/**
 * Handles an authenticated `POST /api/account/set-password` request allowing an
 * OAuth-first user (who has no `'credential'` account row yet) to add a password.
 *
 * Better Auth intentionally marks `auth.api.setPassword` as `serverOnly`, so this
 * wrapper enforces same-origin CSRF checks before delegating to `auth.api.setPassword`
 * (which also enforces `sensitiveSessionMiddleware` and password length bounds).
 */
export async function handleSetPasswordRequest(
	request: Request,
	auth: Auth,
): Promise<Response> {
	if (request.method !== 'POST') {
		return jsonResponse({ message: 'Method not allowed.' }, 405);
	}

	const expectedOrigin = new URL(request.url).origin;
	const requestOrigin = request.headers.get('origin');
	if (!requestOrigin || requestOrigin !== expectedOrigin) {
		return jsonResponse({ message: 'Forbidden: invalid request origin.' }, 403);
	}

	let parsedBody: unknown;
	try {
		parsedBody = await request.json();
	} catch {
		return jsonResponse({ message: 'Invalid JSON request body.' }, 400);
	}

	const newPassword =
		typeof parsedBody === 'object' &&
		parsedBody !== null &&
		'newPassword' in parsedBody &&
		typeof (parsedBody as { newPassword?: unknown }).newPassword === 'string'
			? (parsedBody as { newPassword: string }).newPassword
			: '';

	if (!newPassword) {
		return jsonResponse({ message: 'newPassword is required.' }, 400);
	}

	try {
		const result = await auth.api.setPassword({
			body: { newPassword },
			headers: request.headers,
		});
		return jsonResponse({ status: result.status }, 200);
	} catch (error) {
		if (error instanceof APIError) {
			return jsonResponse(
				{
					message: error.body?.message ?? error.message ?? 'Unable to set password.',
					code: error.body?.code,
				},
				error.statusCode || 400,
			);
		}
		throw error;
	}
}
