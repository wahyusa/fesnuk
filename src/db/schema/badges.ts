import { relations, sql } from 'drizzle-orm';
import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { user } from './auth';

const nowMs = sql`(cast(unixepoch('subsecond') * 1000 as integer))`;

export const userBadge = sqliteTable(
	'user_badge',
	{
		id: text('id').primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		badgeSlug: text('badge_slug').notNull(),
		awardedAt: integer('awarded_at', { mode: 'timestamp_ms' }).default(nowMs).notNull(),
	},
	(table) => [
		uniqueIndex('user_badge_user_slug_uidx').on(table.userId, table.badgeSlug),
		index('user_badge_userId_idx').on(table.userId),
	],
);

export const userBadgeRelations = relations(userBadge, ({ one }) => ({
	user: one(user, {
		fields: [userBadge.userId],
		references: [user.id],
	}),
}));
