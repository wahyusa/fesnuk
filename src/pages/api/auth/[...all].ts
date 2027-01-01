import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { createAuth } from '../../../lib/auth';
import { resolveTurnstileConfig } from '../../../lib/env';
import { enforceAuthTurnstileGate } from '../../../lib/turnstile';

/**
 * Catch-all Better Auth HTTP handler (`/api/auth/*`).
 * Enforces Cloudflare Turnstile siteverify on public sign-in/register/password-reset POST routes
 * and reuses the request-scoped Better Auth instance created in `src/middleware.ts`.
 */
export const ALL: APIRoute = async (context) => {
	const turnstileError = await enforceAuthTurnstileGate({
		request: context.request,
		turnstile: resolveTurnstileConfig(env),
	});
	if (turnstileError) {
		return turnstileError;
	}

	const auth = context.locals.auth ?? createAuth(env, context.locals.cfContext);
	return auth.handler(context.request);
};
