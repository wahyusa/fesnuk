import { env } from 'cloudflare:workers';
import { defineMiddleware } from 'astro:middleware';
import { createAuth } from './lib/auth';

const AUTH_API_PREFIX = '/api/auth';

export const onRequest = defineMiddleware(async (context, next) => {
	// Skip runtime auth/D1 lookups when prerendering static routes at build time.
	if (context.isPrerendered) {
		return next();
	}

	const auth = createAuth(env, context.locals.cfContext);
	context.locals.auth = auth;
	context.locals.user = null;
	context.locals.session = null;

	const { pathname } = context.url;
	const isAuthApiRoute =
		pathname === AUTH_API_PREFIX || pathname.startsWith(`${AUTH_API_PREFIX}/`);

	// Better Auth handles its own endpoints directly; skip redundant session resolution there.
	if (isAuthApiRoute) {
		return next();
	}

	// Only query session state when the incoming request carries cookies.
	if (context.request.headers.has('cookie')) {
		const activeSession = await auth.api.getSession({
			headers: context.request.headers,
		});

		if (activeSession) {
			context.locals.user = activeSession.user;
			context.locals.session = activeSession.session;
		}
	}

	return next();
});
