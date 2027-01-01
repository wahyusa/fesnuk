import { asc, eq } from 'drizzle-orm';
import { type Database, schema } from '../db/index';
import {
	type BadgeDefinition,
	type BadgeSlug,
	resolveBadgeDefinition,
} from './badges';

export interface AwardedBadge extends BadgeDefinition {
	awardedAt: Date;
}

/**
 * Idempotently grants a badge to a user. Safe to call repeatedly or concurrently;
 * duplicate `(user_id, badge_slug)` pairs are ignored by the unique constraint.
 */
export async function awardBadgeIfMissing(
	db: Database,
	params: { userId: string; badgeSlug: BadgeSlug },
): Promise<void> {
	await db
		.insert(schema.userBadge)
		.values({
			id: crypto.randomUUID(),
			userId: params.userId,
			badgeSlug: params.badgeSlug,
		})
		.onConflictDoNothing();
}

/**
 * Lists all known badges earned by `userId` in chronological order.
 */
export async function listUserBadges(
	db: Database,
	userId: string,
): Promise<AwardedBadge[]> {
	const rows = await db
		.select({
			badgeSlug: schema.userBadge.badgeSlug,
			awardedAt: schema.userBadge.awardedAt,
		})
		.from(schema.userBadge)
		.where(eq(schema.userBadge.userId, userId))
		.orderBy(asc(schema.userBadge.awardedAt), asc(schema.userBadge.badgeSlug));

	const badges: AwardedBadge[] = [];
	for (const row of rows) {
		const definition = resolveBadgeDefinition(row.badgeSlug);
		if (definition) {
			badges.push({
				...definition,
				awardedAt: row.awardedAt,
			});
		}
	}
	return badges;
}

export function isAdminUser(
	user: { role?: string | null } | null | undefined,
): boolean {
	return user?.role === 'admin';
}
