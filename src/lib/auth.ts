import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { createDb, schema } from '../db/index';
import { resolveAuthEnv } from './env';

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
