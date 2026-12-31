import { APIError, betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { username } from 'better-auth/plugins/username';
import { createDb, schema } from '../db/index';
import { resolveAuthEnv } from './env';
import {
	isMatchingDisplayUsername,
	isValidUsername,
	MAX_USERNAME_LENGTH,
	MIN_USERNAME_LENGTH,
	normalizeUsername,
} from './username';

/**
 * Creates a request-scoped Better Auth instance bound to Cloudflare D1 and Worker secrets.
 *
 * Keep instantiation per-request rather than module-global so D1 bindings and
 * `ExecutionContext.waitUntil` remain tied to the active Cloudflare Workers request.
 */
export function createAuth(runtimeEnv: Env, cfContext?: ExecutionContext) {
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
		user: {
			additionalFields: {
				// Sequential public user badge (`#1`, `#2`, ...). `input: false` prevents client spoofing.
				userNumber: {
					type: 'number',
					required: false,
					input: false,
				},
			},
		},
		account: {
			// Encrypt OAuth access/refresh tokens at rest in D1 (backward-compatible with pre-existing tokens).
			encryptOAuthTokens: true,
			accountLinking: {
				enabled: true,
				trustedProviders: ['github', 'google'],
				// Allows an already-signed-in user to explicitly link a provider via `/link-social`
				// even when their secondary social account uses a different email address.
				allowDifferentEmails: true,
				// Prevent locking a user out by unlinking their sole remaining authentication method.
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
						if (typeof newUser.userNumber === 'number') {
							return { data: newUser };
						}

						const [allocated] = await db
							.insert(schema.userNumberSeq)
							.values({})
							.returning({ number: schema.userNumberSeq.number });

						return {
							data: {
								...newUser,
								userNumber: allocated.number,
							},
						};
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
			// Google OAuth placeholder: automatically activates once real GOOGLE_CLIENT_ID
			// and GOOGLE_CLIENT_SECRET values replace the placeholders in .env / Worker secrets.
			google: {
				clientId: authEnv.google?.clientId ?? '',
				clientSecret: authEnv.google?.clientSecret ?? '',
				enabled: authEnv.google !== null,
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
