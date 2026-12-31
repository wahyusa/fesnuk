import type { Auth, AuthSession, AuthUser } from './lib/auth';

declare global {
	namespace App {
		interface Locals {
			auth: Auth;
			user: AuthUser | null;
			session: AuthSession | null;
		}
	}
}
