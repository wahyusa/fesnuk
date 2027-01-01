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
			EMAIL_FROM: bindings.text<string>('fesnuk <noreply@fesn.uk>'),
			EMAIL_REPLY_TO: bindings.text<string>('support@fesn.uk'),
		},
		observability: {
			enabled: true,
			traces: {
				enabled: true,
			},
		},
	},
});
