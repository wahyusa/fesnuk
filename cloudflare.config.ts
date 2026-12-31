import { bindings, defineConfig } from 'cf/config';
import * as entrypoint from '@astrojs/cloudflare/entrypoints/server' with { type: 'cf-worker' };

export default defineConfig({
	worker: {
		name: "fesnuk",
		compatibilityDate: "2026-12-17",
		compatibilityFlags: ['global_fetch_strictly_public'],
		entrypoint,
		env: {
			ASSETS: bindings.assets(),
			DB: bindings.d1({
				id: "538cfac7-1f0b-4a12-bfe9-b7c8f59aa4f9",
				name:"prod-fesnuk-db"
			}),
		},
		observability: {
			enabled: true,
		},
	},
});
