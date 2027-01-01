const MIN_SECRET_LENGTH = 32;
const EXAMPLE_SECRET_PLACEHOLDER = 'replace-with-at-least-32-chars-random-secret';
const DEFAULT_EMAIL_FROM = 'fesnuk <noreply@fesn.uk>';
const DEFAULT_EMAIL_REPLY_TO = 'support@fesn.uk';
export const DEFAULT_TURNSTILE_SITE_KEY = '0x4AAAAAAHMaAA2R53JlCjF3';

export interface OAuthProviderCredentials {
	clientId: string;
	clientSecret: string;
}

export interface EmailDeliveryConfig {
	resendApiKey: string | null;
	from: string;
	replyTo: string | null;
	allowConsoleFallback: boolean;
}

export interface MidtransPaymentConfig {
	clientKey: string | null;
	serverKey: string;
	isProduction: boolean;
}

export type PaymentCheckoutMode = 'disabled' | 'sandbox' | 'production';

export interface TurnstileConfig {
	siteKey: string;
	secretKey: string;
	expectedHostnames: ReadonlySet<string>;
}

export interface ResolvedAuthEnv {
	secret: string;
	baseURL: string;
	github: OAuthProviderCredentials | null;
	google: OAuthProviderCredentials | null;
	email: EmailDeliveryConfig;
}

function isPlaceholderOrEmpty(value: string | undefined): boolean {
	if (!value) return true;
	const trimmed = value.trim();
	return trimmed.length === 0 || trimmed.toLowerCase().startsWith('placeholder_');
}

function isLocalhostUrl(urlString: string): boolean {
	const { hostname } = new URL(urlString);
	return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
}

function resolveOAuthCredentials(
	providerLabel: string,
	idEnvKey: string,
	secretEnvKey: string,
	rawClientId: string | undefined,
	rawClientSecret: string | undefined,
): OAuthProviderCredentials | null {
	const idMissing = isPlaceholderOrEmpty(rawClientId);
	const secretMissing = isPlaceholderOrEmpty(rawClientSecret);

	if (idMissing && secretMissing) {
		return null;
	}

	if (idMissing || secretMissing) {
		throw new Error(
			`Incomplete ${providerLabel} OAuth configuration: set both ${idEnvKey} and ${secretEnvKey} (or leave both as placeholders to keep ${providerLabel} login disabled).`,
		);
	}

	return {
		clientId: rawClientId!.trim(),
		clientSecret: rawClientSecret!.trim(),
	};
}

function resolveRequiredSecret(rawSecret: string | undefined): string {
	const secret = rawSecret?.trim() ?? '';
	if (secret.length < MIN_SECRET_LENGTH || secret === EXAMPLE_SECRET_PLACEHOLDER) {
		throw new Error(
			`Invalid BETTER_AUTH_SECRET: provide a random secret of at least ${MIN_SECRET_LENGTH} characters (e.g. \`openssl rand -base64 32\`).`,
		);
	}
	return secret;
}

function resolveBaseUrl(rawBaseUrl: string | undefined): string {
	const candidate = rawBaseUrl?.trim() ?? '';
	if (!candidate) {
		throw new Error('Missing BETTER_AUTH_URL: set the public base URL of the app (e.g. http://localhost:4321).');
	}

	let parsed: URL;
	try {
		parsed = new URL(candidate);
	} catch {
		throw new Error(`Invalid BETTER_AUTH_URL "${candidate}": expected a valid http(s) URL.`);
	}

	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
		throw new Error(`Invalid BETTER_AUTH_URL "${candidate}": protocol must be http: or https:.`);
	}

	return candidate.replace(/\/+$/, '');
}

function resolveEmailConfig(runtimeEnv: Env, baseURL: string): EmailDeliveryConfig {
	const resendApiKey = isPlaceholderOrEmpty(runtimeEnv.RESEND_API_KEY)
		? null
		: runtimeEnv.RESEND_API_KEY.trim();

	const from = runtimeEnv.EMAIL_FROM?.trim() || DEFAULT_EMAIL_FROM;
	const rawReplyTo = runtimeEnv.EMAIL_REPLY_TO?.trim();
	const replyTo =
		rawReplyTo === ''
			? null
			: rawReplyTo ?? DEFAULT_EMAIL_REPLY_TO;

	return {
		resendApiKey,
		from,
		replyTo,
		allowConsoleFallback: isLocalhostUrl(baseURL),
	};
}

/**
 * Validates and normalizes authentication environment bindings from Cloudflare Workers `env`.
 */
export function resolveAuthEnv(runtimeEnv: Env): ResolvedAuthEnv {
	const baseURL = resolveBaseUrl(runtimeEnv.BETTER_AUTH_URL);

	return {
		secret: resolveRequiredSecret(runtimeEnv.BETTER_AUTH_SECRET),
		baseURL,
		github: resolveOAuthCredentials(
			'GitHub',
			'GITHUB_CLIENT_ID',
			'GITHUB_CLIENT_SECRET',
			runtimeEnv.GITHUB_CLIENT_ID,
			runtimeEnv.GITHUB_CLIENT_SECRET,
		),
		google: resolveOAuthCredentials(
			'Google',
			'GOOGLE_CLIENT_ID',
			'GOOGLE_CLIENT_SECRET',
			runtimeEnv.GOOGLE_CLIENT_ID,
			runtimeEnv.GOOGLE_CLIENT_SECRET,
		),
		email: resolveEmailConfig(runtimeEnv, baseURL),
	};
}

/**
 * Returns non-sensitive booleans indicating which OAuth providers have real credentials configured.
 */
export function getConfiguredOAuthProviders(runtimeEnv: Env): {
	github: boolean;
	google: boolean;
} {
	const authEnv = resolveAuthEnv(runtimeEnv);
	return {
		github: authEnv.github !== null,
		google: authEnv.google !== null,
	};
}

/**
 * Validates and resolves Midtrans Core API QRIS credentials from Workers `env`.
 * Returns `null` when `MIDTRANS_SERVER_KEY` is omitted or left as a `placeholder_*`.
 */
export function resolveMidtransConfig(
	runtimeEnv: Pick<
		Env,
		'MIDTRANS_CLIENT_KEY' | 'MIDTRANS_SERVER_KEY' | 'MIDTRANS_IS_PRODUCTION'
	>,
): MidtransPaymentConfig | null {
	if (isPlaceholderOrEmpty(runtimeEnv.MIDTRANS_SERVER_KEY)) {
		return null;
	}

	const serverKey = runtimeEnv.MIDTRANS_SERVER_KEY.trim();
	const clientKey = isPlaceholderOrEmpty(runtimeEnv.MIDTRANS_CLIENT_KEY)
		? null
		: runtimeEnv.MIDTRANS_CLIENT_KEY.trim();
	const rawMode = runtimeEnv.MIDTRANS_IS_PRODUCTION?.trim().toLowerCase() ?? '';

	let isProduction = false;
	if (rawMode === 'true') {
		isProduction = true;
	} else if (rawMode === '' || rawMode === 'false' || isPlaceholderOrEmpty(rawMode)) {
		isProduction = false;
	} else {
		throw new Error(
			`Invalid MIDTRANS_IS_PRODUCTION "${runtimeEnv.MIDTRANS_IS_PRODUCTION}": expected "true" or "false".`,
		);
	}

	if (isProduction && serverKey.startsWith('SB-Mid-server-')) {
		throw new Error(
			'Invalid MIDTRANS_SERVER_KEY: sandbox server keys ("SB-Mid-server-...") cannot be used when MIDTRANS_IS_PRODUCTION="true".',
		);
	}

	if (isProduction && clientKey?.startsWith('SB-Mid-client-')) {
		throw new Error(
			'Invalid MIDTRANS_CLIENT_KEY: sandbox client keys ("SB-Mid-client-...") cannot be used when MIDTRANS_IS_PRODUCTION="true".',
		);
	}

	return {
		clientKey,
		serverKey,
		isProduction,
	};
}

export function getPaymentCheckoutMode(
	runtimeEnv: Pick<
		Env,
		'MIDTRANS_CLIENT_KEY' | 'MIDTRANS_SERVER_KEY' | 'MIDTRANS_IS_PRODUCTION'
	>,
): PaymentCheckoutMode {
	const config = resolveMidtransConfig(runtimeEnv);
	if (!config) return 'disabled';
	return config.isProduction ? 'production' : 'sandbox';
}

export function isPaymentGatewayConfigured(
	runtimeEnv: Pick<
		Env,
		'MIDTRANS_CLIENT_KEY' | 'MIDTRANS_SERVER_KEY' | 'MIDTRANS_IS_PRODUCTION'
	>,
): boolean {
	return resolveMidtransConfig(runtimeEnv) !== null;
}

/**
 * Resolves Cloudflare Turnstile widget & canonical siteverify configuration.
 * Returns `null` when `TURNSTILE_SECRET` is omitted or left as a `placeholder_*`
 * so widget rendering and server-side siteverify enable/disable atomically together.
 */
export function resolveTurnstileConfig(
	runtimeEnv: Pick<
		Env,
		| 'BETTER_AUTH_URL'
		| 'TURNSTILE_SITE_KEY'
		| 'TURNSTILE_SECRET'
		| 'TURNSTILE_HOSTNAMES'
	>,
): TurnstileConfig | null {
	if (isPlaceholderOrEmpty(runtimeEnv.TURNSTILE_SECRET)) {
		return null;
	}

	const baseURL = resolveBaseUrl(runtimeEnv.BETTER_AUTH_URL);
	const isLocal = isLocalhostUrl(baseURL);
	const secretKey = runtimeEnv.TURNSTILE_SECRET.trim();
	const rawSiteKey = runtimeEnv.TURNSTILE_SITE_KEY?.trim() ?? '';
	const siteKey = isPlaceholderOrEmpty(rawSiteKey)
		? DEFAULT_TURNSTILE_SITE_KEY
		: rawSiteKey;

	const rawHostnames = isPlaceholderOrEmpty(runtimeEnv.TURNSTILE_HOSTNAMES)
		? ''
		: (runtimeEnv.TURNSTILE_HOSTNAMES?.trim() ?? '');

	const parsedHostnames = rawHostnames
		? rawHostnames
				.split(',')
				.map((hostname) => hostname.trim().toLowerCase())
				.filter(Boolean)
		: isLocal
			? ['localhost', '127.0.0.1']
			: [new URL(baseURL).hostname.toLowerCase()];

	if (parsedHostnames.length === 0) {
		throw new Error(
			'Invalid TURNSTILE_HOSTNAMES: provide at least one expected frontend hostname.',
		);
	}

	if (
		!isLocal &&
		parsedHostnames.some(
			(hostname) =>
				hostname === 'localhost' ||
				hostname === '127.0.0.1' ||
				hostname === '::1',
		)
	) {
		throw new Error(
			'Invalid TURNSTILE_HOSTNAMES: production deployments must not allow localhost or 127.0.0.1.',
		);
	}

	return {
		siteKey,
		secretKey,
		expectedHostnames: new Set(parsedHostnames),
	};
}
