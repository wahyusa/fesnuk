import * as entrypoint from '@astrojs/cloudflare/entrypoints/server' with { type: 'cf-worker' };
import { bindings, defineConfig } from 'cf/config';

export default defineConfig({
	worker: {
		name: 'fesnuk',
		compatibilityDate: '2026-12-17',
		// `nodejs_compat` is required by Better Auth (`node:async_hooks` / `node:crypto`).
		compatibilityFlags: ['nodejs_compat', 'global_fetch_strictly_public'],
		entrypoint,
		env: {
			ASSETS: bindings.assets(),
			DB: bindings.d1({
				id: '538cfac7-1f0b-4a12-bfe9-b7c8f59aa4f9',
				name: 'prod-fesnuk-db',
			}),
			BETTER_AUTH_SECRET: bindings.secret(),
			BETTER_AUTH_URL: bindings.secret(),
			GITHUB_CLIENT_ID: bindings.secret(),
			GITHUB_CLIENT_SECRET: bindings.secret(),
			GOOGLE_CLIENT_ID: bindings.secret(),
			GOOGLE_CLIENT_SECRET: bindings.secret(),
			RESEND_API_KEY: bindings.secret(),
			EMAIL_FROM: bindings.secret(),
			EMAIL_REPLY_TO: bindings.secret(),
			MIDTRANS_CLIENT_KEY: bindings.secret(),
			MIDTRANS_SERVER_KEY: bindings.secret(),
			MIDTRANS_IS_PRODUCTION: bindings.secret(),
			TURNSTILE_SITE_KEY: bindings.secret(),
			TURNSTILE_SECRET: bindings.secret(),
			TURNSTILE_HOSTNAMES: bindings.secret(),
		},
		observability: {
			enabled: true,
			traces: {
				enabled: true,
			},
		},
	},
});
