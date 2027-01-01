export const MIN_USERNAME_LENGTH = 3;
export const MAX_USERNAME_LENGTH = 24;

/**
 * Usernames allow ASCII letters, digits, and underscores only.
 * Keeping characters strictly within RFC 3986 `unreserved` guarantees `/@username`
 * never requires percent-encoding or collides with path delimiters.
 */
export const USERNAME_REGEX = /^[a-zA-Z0-9_]+$/;

/**
 * Handles reserved to prevent route confusion and staff/system impersonation.
 */
export const RESERVED_USERNAMES: ReadonlySet<string> = new Set([
	'account',
	'accounts',
	'admin',
	'administrator',
	'api',
	'app',
	'assets',
	'auth',
	'cdn',
	'cert',
	'certificates',
	'checkout',
	'contact',
	'course',
	'courses',
	'dashboard',
	'explore',
	'feed',
	'fesnuk',
	'help',
	'home',
	'login',
	'logout',
	'me',
	'mod',
	'moderator',
	'null',
	'oauth',
	'official',
	'onboarding',
	'order',
	'orders',
	'owner',
	'passkey',
	'payment',
	'payments',
	'privacy',
	'profile',
	'refund',
	'refunds',
	'register',
	'root',
	'search',
	'security',
	'session',
	'settings',
	'signin',
	'signout',
	'signup',
	'staff',
	'static',
	'status',
	'support',
	'system',
	'terms',
	'undefined',
	'user',
	'users',
	'verify',
	'webhook',
	'webhooks',
]);

export type UsernameValidationFailure =
	| 'too_short'
	| 'too_long'
	| 'invalid_characters'
	| 'reserved';

export type UsernameValidationResult =
	| { valid: true; normalized: string; display: string }
	| { valid: false; reason: UsernameValidationFailure };

export function normalizeUsername(input: string): string {
	return input.trim().toLowerCase();
}

export function validateUsernameInput(input: string): UsernameValidationResult {
	const trimmed = input.trim();

	if (trimmed.length < MIN_USERNAME_LENGTH) {
		return { valid: false, reason: 'too_short' };
	}

	if (trimmed.length > MAX_USERNAME_LENGTH) {
		return { valid: false, reason: 'too_long' };
	}

	if (!USERNAME_REGEX.test(trimmed)) {
		return { valid: false, reason: 'invalid_characters' };
	}

	const normalized = trimmed.toLowerCase();
	if (RESERVED_USERNAMES.has(normalized)) {
		return { valid: false, reason: 'reserved' };
	}

	return {
		valid: true,
		normalized,
		display: trimmed,
	};
}

export function isValidUsername(input: string): boolean {
	return validateUsernameInput(input).valid;
}

/**
 * Ensures `displayUsername` is solely a letter-casing variant of the user's owned `username`
 * (e.g. `ThinkPad` for `thinkpad`), preventing a user from setting `displayUsername: "Admin"`
 * on an unrelated handle.
 */
export function isMatchingDisplayUsername(username: string, displayUsername: string): boolean {
	const baseCheck = validateUsernameInput(username);
	const displayCheck = validateUsernameInput(displayUsername);
	if (!baseCheck.valid || !displayCheck.valid) {
		return false;
	}
	return baseCheck.normalized === displayCheck.normalized;
}

/**
 * Builds a safe, leading-slash-anchored canonical profile path (`/@username`).
 * Always includes the leading `/` so resolving against an origin never produces
 * `https://fesn.uk@attacker.tld` Basic-Auth URL userinfo syntax.
 */
export function buildProfilePath(username: string): string {
	const result = validateUsernameInput(username);
	if (!result.valid) {
		throw new Error(`Cannot build profile path for invalid username "${username}" (${result.reason}).`);
	}
	return `/@${result.normalized}`;
}
