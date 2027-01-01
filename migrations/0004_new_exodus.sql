CREATE TABLE `course_certificate` (
	`id` text PRIMARY KEY NOT NULL,
	`code` text NOT NULL,
	`user_id` text NOT NULL,
	`course_slug` text NOT NULL,
	`issued_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`certified_version` integer NOT NULL,
	`patched_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `course_certificate_code_unique` ON `course_certificate` (`code`);--> statement-breakpoint
CREATE UNIQUE INDEX `course_certificate_user_slug_uidx` ON `course_certificate` (`user_id`,`course_slug`);--> statement-breakpoint
CREATE INDEX `course_certificate_user_idx` ON `course_certificate` (`user_id`);--> statement-breakpoint
CREATE TABLE `course_lesson_progress` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`course_slug` text NOT NULL,
	`lesson_id` text NOT NULL,
	`completed_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `course_lesson_progress_user_course_lesson_uidx` ON `course_lesson_progress` (`user_id`,`course_slug`,`lesson_id`);--> statement-breakpoint
CREATE INDEX `course_lesson_progress_user_course_idx` ON `course_lesson_progress` (`user_id`,`course_slug`);