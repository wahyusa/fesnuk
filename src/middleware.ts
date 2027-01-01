import { env } from 'cloudflare:workers';
import { defineMiddleware } from 'astro:middleware';
import { createAuth } from './lib/auth';
import {
	resolvePercentEncodedProfileRedirect,
	shouldRedirectToOnboarding,
} from './lib/routing';
import { applySecurityHeaders } from './lib/security-headers';

const AUTH_API_PREFIX = '/api/auth';

export const onRequest = defineMiddleware(async (context, next) => {
	// Skip runtime auth/D1 lookups when prerendering static routes at build time.
	if (context.isPrerendered) {
		return next();
	}

	const canonicalProfileRedirect = resolvePercentEncodedProfileRedirect(context.url);
	if (canonicalProfileRedirect) {
		return applySecurityHeaders(
			context.redirect(canonicalProfileRedirect, 301),
			context.url,
		);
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
		return applySecurityHeaders(await next(), context.url);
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

	if (
		shouldRedirectToOnboarding({
			method: context.request.method,
			pathname,
			hasUser: context.locals.user !== null,
			username: context.locals.user?.username,
		})
	) {
		return applySecurityHeaders(
			context.redirect('/onboarding', 302),
			context.url,
		);
	}

	return applySecurityHeaders(await next(), context.url);
});
