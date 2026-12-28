CREATE TABLE `pull_request_watches` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	`session_id` text NOT NULL,
	`repo` text NOT NULL,
	`number` integer NOT NULL,
	`goal` text NOT NULL,
	`fix` integer NOT NULL,
	`asked_event_id` text NOT NULL,
	`state` text NOT NULL,
	`next_read_at` text NOT NULL,
	`checked_at` text NOT NULL,
	`outcome` text,
	FOREIGN KEY (`session_id`) REFERENCES `chat_sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_pull_request_watches_active` ON `pull_request_watches` (`session_id`,`repo`,`number`) WHERE outcome IS NULL;--> statement-breakpoint
CREATE INDEX `idx_pull_request_watches_session` ON `pull_request_watches` (`session_id`,`created_at`);