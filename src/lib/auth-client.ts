import { createAuthClient } from 'better-auth/client';

/**
 * Browser client for Better Auth endpoints (`/api/auth/*` on the current origin).
 */
export const authClient = createAuthClient();

export const { signIn, signOut, getSession } = authClient;
