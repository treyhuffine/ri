CREATE TABLE `pull_request_chats` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	`repo` text NOT NULL,
	`number` integer NOT NULL,
	`session_id` text NOT NULL,
	`source` text NOT NULL,
	`result_id` text,
	FOREIGN KEY (`session_id`) REFERENCES `chat_sessions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`result_id`) REFERENCES `work_results`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_pull_request_chats_pr` ON `pull_request_chats` (`repo`,`number`);--> statement-breakpoint
CREATE INDEX `idx_pull_request_chats_session` ON `pull_request_chats` (`session_id`);--> statement-breakpoint
CREATE INDEX `idx_pull_request_chats_result` ON `pull_request_chats` (`result_id`);--> statement-breakpoint
CREATE TABLE `pull_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	`viewer` text NOT NULL,
	`repo` text NOT NULL,
	`number` integer NOT NULL,
	`section` text,
	`summary` text NOT NULL,
	`details` text,
	`etag` text,
	`fetched_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_pull_requests_inbox` ON `pull_requests` (`viewer`,`section`);