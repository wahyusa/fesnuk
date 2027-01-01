const MIN_SECRET_LENGTH = 32;
const EXAMPLE_SECRET_PLACEHOLDER = 'replace-with-at-least-32-chars-random-secret';
const DEFAULT_EMAIL_FROM = 'fesnuk <noreply@fesn.uk>';
const DEFAULT_EMAIL_REPLY_TO = 'support@fesn.uk';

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
