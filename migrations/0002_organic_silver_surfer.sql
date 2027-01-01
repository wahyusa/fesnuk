CREATE TABLE `user_badge` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`badge_slug` text NOT NULL,
	`awarded_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_badge_user_slug_uidx` ON `user_badge` (`user_id`,`badge_slug`);--> statement-breakpoint
CREATE INDEX `user_badge_userId_idx` ON `user_badge` (`user_id`);--> statement-breakpoint
ALTER TABLE `user` ADD `role` text DEFAULT 'user' NOT NULL;--> statement-breakpoint
UPDATE `user`
SET `role` = 'admin'
WHERE `user_number` = 1;--> statement-breakpoint
INSERT OR IGNORE INTO `user_badge` (`id`, `user_id`, `badge_slug`)
SELECT 'ub_top1_' || `id`, `id`, 'top_1_curiosity'
FROM `user`;--> statement-breakpoint
INSERT OR IGNORE INTO `user_badge` (`id`, `user_id`, `badge_slug`)
SELECT 'ub_early_' || `id`, `id`, 'early_supporter'
FROM `user`
WHERE `user_number` IS NOT NULL AND `user_number` <= 50;
