CREATE TABLE `user_number_seq` (
	`number` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`allocated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL
);
--> statement-breakpoint
ALTER TABLE `user` ADD `username` text;--> statement-breakpoint
ALTER TABLE `user` ADD `display_username` text;--> statement-breakpoint
ALTER TABLE `user` ADD `user_number` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `user_username_unique` ON `user` (`username`);--> statement-breakpoint
CREATE UNIQUE INDEX `user_user_number_unique` ON `user` (`user_number`);--> statement-breakpoint
UPDATE `user`
SET `user_number` = (
	SELECT COUNT(*)
	FROM `user` AS `u2`
	WHERE `u2`.`created_at` < `user`.`created_at`
		OR (`u2`.`created_at` = `user`.`created_at` AND `u2`.`id` <= `user`.`id`)
)
WHERE `user_number` IS NULL;--> statement-breakpoint
INSERT INTO `user_number_seq` (`number`)
SELECT `user_number`
FROM `user`
WHERE `user_number` IS NOT NULL
ORDER BY `user_number` ASC;
