import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { createAuth } from '../../../lib/auth';
import { handleSetPasswordRequest } from '../../../lib/set-password';

export const POST: APIRoute = async (context) => {
	const auth = context.locals.auth ?? createAuth(env, context.locals.cfContext);
	return handleSetPasswordRequest(context.request, auth);
};
