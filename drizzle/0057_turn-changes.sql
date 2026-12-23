CREATE TABLE `restore_operations` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	`session_id` text NOT NULL,
	`device_id` text NOT NULL,
	`execution_id` text,
	`generation` integer,
	`heard_at` text NOT NULL,
	`turn_id` text,
	`undoes` text,
	`member_id` text,
	`result` text,
	`conversation` text,
	`told_at` text,
	FOREIGN KEY (`session_id`) REFERENCES `chat_sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_restore_operations_session` ON `restore_operations` (`session_id`,`heard_at`);--> statement-breakpoint
CREATE TABLE `turn_changes` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	`session_id` text NOT NULL,
	`device_id` text NOT NULL,
	`execution_id` text,
	`generation` integer,
	`heard_at` text NOT NULL,
	`anchor_event_id` text,
	`report` text NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `chat_sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_turn_changes_session` ON `turn_changes` (`session_id`,`heard_at`);