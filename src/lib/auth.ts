import { APIError, betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { username } from 'better-auth/plugins/username';
import { createDb, schema } from '../db/index';
import { awardBadgeIfMissing } from './badge-awards';
import { shouldAutoAwardEarlySupporter } from './badges';
import {
	buildPasswordResetEmail,
	buildVerificationEmail,
	sendTransactionalEmail,
} from './email';
import { resolveAuthEnv } from './env';
import { hashWorkerPassword, verifyWorkerPassword } from './password';
import {
	isMatchingDisplayUsername,
	isValidUsername,
	MAX_USERNAME_LENGTH,
	MIN_USERNAME_LENGTH,
	normalizeUsername,
} from './username';

export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;

export interface CreateAuthOptions {
	emailFetcher?: typeof fetch;
}

/**
 * Creates a request-scoped Better Auth instance bound to Cloudflare D1 and Worker secrets.
 *
 * Keep instantiation per-request rather than module-global so D1 bindings and
 * `ExecutionContext.waitUntil` remain tied to the active Cloudflare Workers request.
 */
export function createAuth(
	runtimeEnv: Env,
	cfContext?: ExecutionContext,
	options?: CreateAuthOptions,
) {
	const authEnv = resolveAuthEnv(runtimeEnv);
	const db = createDb(runtimeEnv.DB);

	return betterAuth({
		appName: 'fesnuk',
		baseURL: authEnv.baseURL,
		secret: authEnv.secret,
		database: drizzleAdapter(db, {
			provider: 'sqlite',
			schema,
		}),
		emailAndPassword: {
			enabled: true,
			// Registration requires GitHub OAuth; email + password is strictly an opt-in login method added in /settings.
			disableSignUp: true,
			requireEmailVerification: true,
			minPasswordLength: MIN_PASSWORD_LENGTH,
			maxPasswordLength: MAX_PASSWORD_LENGTH,
			revokeSessionsOnPasswordReset: true,
			password: {
				hash: hashWorkerPassword,
				verify: verifyWorkerPassword,
			},
			async sendResetPassword({ user, url }) {
				const message = buildPasswordResetEmail({
					recipientEmail: user.email,
					recipientName: user.name,
					resetUrl: url,
				});
				await sendTransactionalEmail(message, authEnv.email, options?.emailFetcher);
			},
		},
		emailVerification: {
			sendOnSignUp: true,
			sendOnSignIn: true,
			autoSignInAfterVerification: true,
			expiresIn: 3600,
			async sendVerificationEmail({ user, url }) {
				const message = buildVerificationEmail({
					recipientEmail: user.email,
					recipientName: user.name,
					verifyUrl: url,
				});
				await sendTransactionalEmail(message, authEnv.email, options?.emailFetcher);
			},
		},
		user: {
			deleteUser: {
				enabled: true,
			},
			additionalFields: {
				// Sequential public user badge (`#1`, `#2`, ...). `input: false` prevents client spoofing.
				userNumber: {
					type: 'number',
					required: false,
					input: false,
				},
				// Authorization role (`'user'` | `'admin'`). `input: false` prevents privilege escalation.
				role: {
					type: 'string',
					required: false,
					defaultValue: 'user',
					input: false,
				},
			},
		},
		account: {
			// Encrypt OAuth access/refresh tokens at rest in D1 (backward-compatible with pre-existing tokens).
			encryptOAuthTokens: true,
			accountLinking: {
				enabled: true,
				// Secondary providers (e.g. Google) must be explicitly connected in /settings after signing in,
				// never silently auto-linked on unauthenticated login.
				disableImplicitLinking: true,
				trustedProviders: ['github', 'google'],
				// Allows an already-signed-in user to explicitly link a provider via `/link-social`
				// even when their secondary social account uses a different email address.
				allowDifferentEmails: true,
				// Option B: any method (including GitHub) can be unlinked once 2+ methods exist,
				// while the last remaining authentication method cannot be unlinked.
				allowUnlinkingAll: false,
			},
		},
		plugins: [
			username({
				minUsernameLength: MIN_USERNAME_LENGTH,
				maxUsernameLength: MAX_USERNAME_LENGTH,
				usernameNormalization: normalizeUsername,
				usernameValidator: isValidUsername,
				displayUsernameValidator: isValidUsername,
				validationOrder: {
					username: 'post-normalization',
					displayUsername: 'pre-normalization',
				},
			}),
		],
		databaseHooks: {
			user: {
				create: {
					async before(newUser) {
						const allocatedNumber =
							typeof newUser.userNumber === 'number'
								? newUser.userNumber
								: (
										await db
											.insert(schema.userNumberSeq)
											.values({})
											.returning({ number: schema.userNumberSeq.number })
									)[0]!.number;

						return {
							data: {
								...newUser,
								userNumber: allocatedNumber,
								role: allocatedNumber === 1 ? 'admin' : 'user',
							},
						};
					},
					async after(createdUser) {
						const userNumber = (createdUser as { userNumber?: number | null })
							.userNumber;
						if (shouldAutoAwardEarlySupporter(userNumber)) {
							await awardBadgeIfMissing(db, {
								userId: createdUser.id,
								badgeSlug: 'early_supporter',
							});
						}
					},
				},
				update: {
					async before(updates, context) {
						const rawUsername =
							typeof updates.username === 'string' ? updates.username : undefined;
						const rawDisplayUsername =
							typeof updates.displayUsername === 'string'
								? updates.displayUsername
								: undefined;

						if (rawUsername === undefined && rawDisplayUsername === undefined) {
							return;
						}

						const sessionUser = context?.context?.session?.user as
							| { username?: string | null }
							| undefined;
						const effectiveUsername = rawUsername ?? sessionUser?.username ?? '';

						// Preserve the user's chosen casing in `displayUsername` while enforcing that
						// `displayUsername` can only differ from `username` in letter casing.
						const candidateDisplay =
							rawDisplayUsername !== undefined
								? rawDisplayUsername.trim()
								: typeof context?.body?.username === 'string'
									? context.body.username.trim()
									: rawUsername!.trim();

						if (!isMatchingDisplayUsername(effectiveUsername, candidateDisplay)) {
							throw new APIError('BAD_REQUEST', {
								message:
									'Display username must match your username (letter casing only).',
							});
						}

						return {
							data: {
								...(rawUsername !== undefined
									? { username: normalizeUsername(rawUsername) }
									: {}),
								displayUsername: candidateDisplay,
							},
						};
					},
				},
			},
		},
		socialProviders: {
			github: {
				clientId: authEnv.github?.clientId ?? '',
				clientSecret: authEnv.github?.clientSecret ?? '',
				enabled: authEnv.github !== null,
			},
			// Google OAuth is login-only for existing accounts that explicitly linked Google in /settings.
			google: {
				clientId: authEnv.google?.clientId ?? '',
				clientSecret: authEnv.google?.clientSecret ?? '',
				enabled: authEnv.google !== null,
				disableSignUp: true,
			},
		},
		advanced: {
			ipAddress: {
				// Trust only Cloudflare's edge-populated client IP header.
				ipAddressHeaders: ['cf-connecting-ip'],
			},
			...(cfContext
				? {
						backgroundTasks: {
							handler: (promise) => {
								cfContext.waitUntil(promise);
							},
						},
					}
				: {}),
		},
	});
}

export type Auth = ReturnType<typeof createAuth>;
export type AuthSession = Auth['$Infer']['Session']['session'];
export type AuthUser = Auth['$Infer']['Session']['user'];
