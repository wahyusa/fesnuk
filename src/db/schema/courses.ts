import { relations, sql } from 'drizzle-orm';
import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { user } from './auth';

const nowMs = sql`(cast(unixepoch('subsecond') * 1000 as integer))`;

export const COURSE_ORDER_STATUSES = ['pending', 'paid', 'expired', 'failed', 'refunded'] as const;
export type CourseOrderStatus = (typeof COURSE_ORDER_STATUSES)[number];

export const COURSE_ENROLLMENT_SOURCES = [
	'purchased',
	'community_unlocked',
	'time_unlocked',
	'free',
	'admin',
] as const;
export type CourseEnrollmentSource = (typeof COURSE_ENROLLMENT_SOURCES)[number];

export const courseOrder = sqliteTable(
	'course_order',
	{
		id: text('id').primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		courseSlug: text('course_slug').notNull(),
		amountIdr: integer('amount_idr').notNull(),
		provider: text('provider').notNull(),
		providerRef: text('provider_ref'),
		qrString: text('qr_string'),
		qrUrl: text('qr_url'),
		status: text('status', { enum: COURSE_ORDER_STATUSES }).default('pending').notNull(),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }),
		paidAt: integer('paid_at', { mode: 'timestamp_ms' }),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(nowMs).notNull(),
	},
	(table) => [
		index('course_order_slug_status_idx').on(table.courseSlug, table.status),
		index('course_order_user_slug_idx').on(table.userId, table.courseSlug),
	],
);

export const courseEnrollment = sqliteTable(
	'course_enrollment',
	{
		id: text('id').primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		courseSlug: text('course_slug').notNull(),
		source: text('source', { enum: COURSE_ENROLLMENT_SOURCES }).notNull(),
		orderId: text('order_id').references(() => courseOrder.id, { onDelete: 'set null' }),
		enrolledAt: integer('enrolled_at', { mode: 'timestamp_ms' }).default(nowMs).notNull(),
		completedAt: integer('completed_at', { mode: 'timestamp_ms' }),
	},
	(table) => [
		uniqueIndex('course_enrollment_user_slug_uidx').on(table.userId, table.courseSlug),
		index('course_enrollment_slug_idx').on(table.courseSlug),
	],
);

export const courseLessonProgress = sqliteTable(
	'course_lesson_progress',
	{
		id: text('id').primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		courseSlug: text('course_slug').notNull(),
		lessonId: text('lesson_id').notNull(),
		completedAt: integer('completed_at', { mode: 'timestamp_ms' }).default(nowMs).notNull(),
	},
	(table) => [
		uniqueIndex('course_lesson_progress_user_course_lesson_uidx').on(
			table.userId,
			table.courseSlug,
			table.lessonId,
		),
		index('course_lesson_progress_user_course_idx').on(table.userId, table.courseSlug),
	],
);

export const courseCertificate = sqliteTable(
	'course_certificate',
	{
		id: text('id').primaryKey(),
		code: text('code').notNull().unique(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		courseSlug: text('course_slug').notNull(),
		issuedAt: integer('issued_at', { mode: 'timestamp_ms' }).default(nowMs).notNull(),
		certifiedVersion: integer('certified_version').notNull(),
		patchedAt: integer('patched_at', { mode: 'timestamp_ms' }),
	},
	(table) => [
		uniqueIndex('course_certificate_user_slug_uidx').on(table.userId, table.courseSlug),
		index('course_certificate_user_idx').on(table.userId),
	],
);

export const courseOrderRelations = relations(courseOrder, ({ one }) => ({
	user: one(user, {
		fields: [courseOrder.userId],
		references: [user.id],
	}),
}));

export const courseEnrollmentRelations = relations(courseEnrollment, ({ one }) => ({
	user: one(user, {
		fields: [courseEnrollment.userId],
		references: [user.id],
	}),
	order: one(courseOrder, {
		fields: [courseEnrollment.orderId],
		references: [courseOrder.id],
	}),
}));

export const courseLessonProgressRelations = relations(courseLessonProgress, ({ one }) => ({
	user: one(user, {
		fields: [courseLessonProgress.userId],
		references: [user.id],
	}),
}));

export const courseCertificateRelations = relations(courseCertificate, ({ one }) => ({
	user: one(user, {
		fields: [courseCertificate.userId],
		references: [user.id],
	}),
}));
