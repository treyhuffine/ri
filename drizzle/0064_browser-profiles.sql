CREATE TABLE `browser_profiles` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	`name` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `workspaces` ADD `browser_profile_id` text;--> statement-breakpoint
ALTER TABLE `workspaces` DROP COLUMN `own_sign_ins`;