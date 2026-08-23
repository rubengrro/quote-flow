CREATE TABLE `quote_shares` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`quote_version_id` text NOT NULL,
	`token` text NOT NULL,
	`created_at` integer NOT NULL,
	`revoked_at` integer,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`quote_version_id`) REFERENCES `quote_versions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `quote_shares_token_unique` ON `quote_shares` (`token`);--> statement-breakpoint
CREATE INDEX `quote_shares_workspace_idx` ON `quote_shares` (`workspace_id`);--> statement-breakpoint
CREATE INDEX `quote_shares_version_idx` ON `quote_shares` (`quote_version_id`);--> statement-breakpoint
ALTER TABLE `quote_versions` ADD `sent_at` integer;--> statement-breakpoint
ALTER TABLE `quote_versions` ADD `valid_until` integer;--> statement-breakpoint
ALTER TABLE `quote_versions` ADD `subtotal_minor` integer;--> statement-breakpoint
ALTER TABLE `quote_versions` ADD `discount_minor` integer;--> statement-breakpoint
ALTER TABLE `quote_versions` ADD `net_minor` integer;--> statement-breakpoint
ALTER TABLE `quote_versions` ADD `charges_total_minor` integer;--> statement-breakpoint
ALTER TABLE `quote_versions` ADD `total_minor` integer;