import type { TurnstileConfig } from './env';

export const TURNSTILE_SITEVERIFY_URL =
	'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TURNSTILE_MAX_TOKEN_LENGTH = 2048;
const TURNSTILE_TIMEOUT_MS = 10_000;

export type TurnstileAction = 'register' | 'login' | 'password_reset';

export type TurnstileVerifyResult =
	| {
			ok: true;
			action: TurnstileAction;
			hostname: string;
	  }
	| {
			ok: false;
			reason:
				| 'missing_or_invalid_token'
				| 'empty_hostname_allowlist'
				| 'siteverify_unreachable'
				| 'siteverify_rejected'
				| 'action_mismatch'
				| 'hostname_mismatch';
	  };

interface SiteverifyPayload {
	success?: unknown;
	action?: unknown;
	hostname?: unknown;
	'error-codes'?: unknown;
}

/**
 * Canonical server-side Cloudflare Turnstile Siteverify validator.
 * Fails closed on network errors, timeouts, non-2xx responses, invalid JSON,
 * `success !== true`, action mismatch, or hostname mismatch.
 */
export async function verifyTurnstileToken(params: {
	token: unknown;
	secretKey: string;
	expectedActions: readonly TurnstileAction[];
	expectedHostnames: ReadonlySet<string>;
	remoteIp?: string | null;
	fetchImpl?: typeof fetch;
}): Promise<TurnstileVerifyResult> {
	if (params.expectedHostnames.size === 0 || params.expectedActions.length === 0) {
		return { ok: false, reason: 'empty_hostname_allowlist' };
	}

	if (
		typeof params.token !== 'string' ||
		params.token.trim().length === 0 ||
		params.token.length > TURNSTILE_MAX_TOKEN_LENGTH
	) {
		return { ok: false, reason: 'missing_or_invalid_token' };
	}

	const fetcher = params.fetchImpl ?? fetch;
	const formBody = new URLSearchParams({
		secret: params.secretKey,
		response: params.token.trim(),
	});
	const cleanIp = params.remoteIp?.trim();
	if (cleanIp) {
		formBody.set('remoteip', cleanIp);
	}

	let result: SiteverifyPayload;
	try {
		const response = await fetcher(TURNSTILE_SITEVERIFY_URL, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			signal: AbortSignal.timeout(TURNSTILE_TIMEOUT_MS),
			body: formBody,
		});
		if (!response.ok) {
			return { ok: false, reason: 'siteverify_unreachable' };
		}
		const parsed = await response.json();
		if (!parsed || typeof parsed !== 'object') {
			return { ok: false, reason: 'siteverify_unreachable' };
		}
		result = parsed as SiteverifyPayload;
	} catch {
		return { ok: false, reason: 'siteverify_unreachable' };
	}

	if (result.success !== true) {
		return { ok: false, reason: 'siteverify_rejected' };
	}

	const actualAction =
		typeof result.action === 'string' ? result.action.trim() : '';
	if (!params.expectedActions.includes(actualAction as TurnstileAction)) {
		return { ok: false, reason: 'action_mismatch' };
	}

	const actualHostname =
		typeof result.hostname === 'string'
			? result.hostname.trim().toLowerCase()
			: '';
	if (!actualHostname || !params.expectedHostnames.has(actualHostname)) {
		return { ok: false, reason: 'hostname_mismatch' };
	}

	return {
		ok: true,
		action: actualAction as TurnstileAction,
		hostname: actualHostname,
	};
}

function forbiddenTurnstileResponse(): Response {
	return new Response(
		JSON.stringify({
			code: 'CAPTCHA_VERIFICATION_FAILED',
			message:
				'Security check failed or expired. Please complete the Cloudflare Turnstile verification and try again.',
		}),
		{
			status: 403,
			headers: {
				'Content-Type': 'application/json',
				'Cache-Control': 'no-store',
			},
		},
	);
}

async function resolveExpectedActionsForAuthRequest(
	request: Request,
	pathname: string,
): Promise<readonly TurnstileAction[] | null> {
	const normalizedPath = pathname.replace(/\/+$/, '');

	if (
		normalizedPath === '/api/auth/sign-in/email' ||
		normalizedPath === '/api/auth/sign-in/username'
	) {
		return ['login'];
	}

	if (normalizedPath === '/api/auth/request-password-reset') {
		return ['password_reset'];
	}

	if (normalizedPath === '/api/auth/sign-in/social') {
		let provider = '';
		try {
			const clonedBody = (await request.clone().json()) as Record<
				string,
				unknown
			>;
			if (clonedBody && typeof clonedBody.provider === 'string') {
				provider = clonedBody.provider.trim().toLowerCase();
			}
		} catch {
			// Let Better Auth reject malformed JSON bodies only after captcha fails closed if token missing
		}

		// Google OAuth is login-only (never allowed in registration).
		if (provider === 'google') {
			return ['login'];
		}

		const surfaceHeader = request.headers
			.get('x-turnstile-surface')
			?.trim()
			.toLowerCase();
		if (surfaceHeader === 'register') {
			return ['register'];
		}
		if (surfaceHeader === 'login') {
			return ['login'];
		}

		return ['register', 'login'];
	}

	return null;
}

/**
 * Enforces Cloudflare Turnstile verification in front of public Better Auth
 * authentication & password-reset endpoints (`POST /api/auth/*`).
 * Returns a `403` JSON `Response` when verification fails, or `null` when allowed.
 */
export async function enforceAuthTurnstileGate(params: {
	request: Request;
	turnstile: TurnstileConfig | null;
	fetchImpl?: typeof fetch;
}): Promise<Response | null> {
	if (!params.turnstile || params.request.method !== 'POST') {
		return null;
	}

	const { pathname } = new URL(params.request.url);
	const expectedActions = await resolveExpectedActionsForAuthRequest(
		params.request,
		pathname,
	);
	if (!expectedActions) {
		return null;
	}

	const token =
		params.request.headers.get('x-captcha-response') ??
		params.request.headers.get('cf-turnstile-response');

	const verdict = await verifyTurnstileToken({
		token,
		secretKey: params.turnstile.secretKey,
		expectedActions,
		expectedHostnames: params.turnstile.expectedHostnames,
		remoteIp: params.request.headers.get('cf-connecting-ip'),
		fetchImpl: params.fetchImpl,
	});

	if (!verdict.ok) {
		return forbiddenTurnstileResponse();
	}

	return null;
}
