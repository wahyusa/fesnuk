const ONBOARDING_PATH = '/onboarding';
const RESET_PASSWORD_PATH = '/reset-password';
const CERTIFICATE_PATH = '/cert';
const TERMS_PATH = '/terms';
const CONTACT_PATH = '/contact';
const AUTH_API_PREFIX = '/api';

/**
 * If a request arrives with a percent-encoded leading `@` (`/%40alice`),
 * returns the canonical `/@alice` path (preserving query string) for a 301 redirect.
 * Returns `null` when no redirect is needed.
 */
export function resolvePercentEncodedProfileRedirect(url: URL): string | null {
	if (!url.pathname.toLowerCase().startsWith('/%40')) {
		return null;
	}

	const handleRemainder = url.pathname.slice(4);
	// Reject empty `/%40` or double-slash `/%40/...` tricks
	if (!handleRemainder || handleRemainder.startsWith('/')) {
		return null;
	}

	return `/@${handleRemainder}${url.search}`;
}

/**
 * Determines whether an authenticated user who has not yet chosen a `@username`
 * should be redirected to `/onboarding` for the given incoming request.
 */
export function shouldRedirectToOnboarding(params: {
	method: string;
	pathname: string;
	hasUser: boolean;
	username: string | null | undefined;
}): boolean {
	if (!params.hasUser || Boolean(params.username)) {
		return false;
	}

	if (params.method !== 'GET') {
		return false;
	}

	const { pathname } = params;

	if (
		pathname === ONBOARDING_PATH ||
		pathname.startsWith(`${ONBOARDING_PATH}/`) ||
		pathname === RESET_PASSWORD_PATH ||
		pathname.startsWith(`${RESET_PASSWORD_PATH}/`) ||
		pathname === CERTIFICATE_PATH ||
		pathname.startsWith(`${CERTIFICATE_PATH}/`) ||
		pathname === TERMS_PATH ||
		pathname.startsWith(`${TERMS_PATH}/`) ||
		pathname === CONTACT_PATH ||
		pathname.startsWith(`${CONTACT_PATH}/`) ||
		pathname === AUTH_API_PREFIX ||
		pathname.startsWith(`${AUTH_API_PREFIX}/`) ||
		pathname.startsWith('/@') ||
		pathname.startsWith('/_')
	) {
		return false;
	}

	// Skip static asset requests (e.g. /favicon.svg, /robots.txt)
	const lastSegment = pathname.split('/').pop() ?? '';
	if (lastSegment.includes('.')) {
		return false;
	}

	return true;
}
