import { createAuthClient } from 'better-auth/client';
import { inferAdditionalFields, usernameClient } from 'better-auth/client/plugins';
import type { Auth } from './auth';

/**
 * Browser client for Better Auth endpoints (`/api/auth/*` on the current origin).
 */
export const authClient = createAuthClient({
	plugins: [usernameClient(), inferAdditionalFields<Auth>()],
});

export const {
	signIn,
	signOut,
	getSession,
	updateUser,
	deleteUser,
	isUsernameAvailable,
	linkSocial,
	unlinkAccount,
	listAccounts,
	requestPasswordReset,
	resetPassword,
	changePassword,
} = authClient;
