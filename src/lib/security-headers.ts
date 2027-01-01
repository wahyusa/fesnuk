const BASE_SECURITY_HEADERS: ReadonlyArray<readonly [string, string]> = [
	['X-Content-Type-Options', 'nosniff'],
	['X-Frame-Options', 'DENY'],
	['Referrer-Policy', 'strict-origin-when-cross-origin'],
	['Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()'],
	[
		'Content-Security-Policy',
		"frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
	],
];

const HSTS_HEADER_VALUE = 'max-age=31536000; includeSubDomains';

/**
 * Attaches baseline defensive HTTP security headers to SSR and API responses
 * without stripping existing headers or `Set-Cookie` values.
 */
export function applySecurityHeaders(
	response: Response,
	requestUrl: URL,
): Response {
	const applyTo = (headers: Headers) => {
		for (const [name, value] of BASE_SECURITY_HEADERS) {
			if (!headers.has(name)) {
				headers.set(name, value);
			}
		}
		if (
			requestUrl.protocol === 'https:' &&
			!headers.has('Strict-Transport-Security')
		) {
			headers.set('Strict-Transport-Security', HSTS_HEADER_VALUE);
		}
	};

	try {
		applyTo(response.headers);
		return response;
	} catch {
		// Fallback for immutable `Response.redirect(...)` instances in Workers
		const cloned = new Response(response.body, response);
		applyTo(cloned.headers);
		return cloned;
	}
}
