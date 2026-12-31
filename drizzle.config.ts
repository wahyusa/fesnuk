import { defineConfig } from 'drizzle-kit';
import { resolveLocalD1SqlitePath, toLibsqlFileUrl } from './src/db/local-d1';

export default defineConfig({
	dialect: 'sqlite',
	schema: './src/db/schema/index.ts',
	out: './migrations',
	dbCredentials: {
		url: toLibsqlFileUrl(resolveLocalD1SqlitePath()),
	},
	strict: true,
	verbose: true,
});
