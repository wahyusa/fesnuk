CREATE TABLE `course_enrollment` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`course_slug` text NOT NULL,
	`source` text NOT NULL,
	`order_id` text,
	`enrolled_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`completed_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_id`) REFERENCES `course_order`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `course_enrollment_user_slug_uidx` ON `course_enrollment` (`user_id`,`course_slug`);--> statement-breakpoint
CREATE INDEX `course_enrollment_slug_idx` ON `course_enrollment` (`course_slug`);--> statement-breakpoint
CREATE TABLE `course_order` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`course_slug` text NOT NULL,
	`amount_idr` integer NOT NULL,
	`provider` text NOT NULL,
	`provider_ref` text,
	`qr_string` text,
	`qr_url` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`expires_at` integer,
	`paid_at` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `course_order_slug_status_idx` ON `course_order` (`course_slug`,`status`);--> statement-breakpoint
CREATE INDEX `course_order_user_slug_idx` ON `course_order` (`user_id`,`course_slug`);