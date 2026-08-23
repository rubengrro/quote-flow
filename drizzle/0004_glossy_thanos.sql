CREATE TABLE `quote_decisions` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`quote_version_id` text NOT NULL,
	`quote_share_id` text NOT NULL,
	`decision` text NOT NULL,
	`message` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`quote_version_id`) REFERENCES `quote_versions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`quote_share_id`) REFERENCES `quote_shares`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `quote_decisions_workspace_idx` ON `quote_decisions` (`workspace_id`);--> statement-breakpoint
CREATE INDEX `quote_decisions_version_idx` ON `quote_decisions` (`quote_version_id`);--> statement-breakpoint
ALTER TABLE `quote_versions` ADD `title` text DEFAULT 'Quote' NOT NULL;