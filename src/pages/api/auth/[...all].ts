import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { createAuth } from '../../../lib/auth';

export const prerender = false;

/**
 * Catch-all Better Auth HTTP handler (`/api/auth/*`).
 * Reuses the request-scoped instance created in `src/middleware.ts`.
 */
export const ALL: APIRoute = async (context) => {
	const auth = context.locals.auth ?? createAuth(env, context.locals.cfContext);
	return auth.handler(context.request);
};
