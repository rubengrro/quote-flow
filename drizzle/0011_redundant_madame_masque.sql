CREATE TABLE `services` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`unit_price_minor` integer NOT NULL,
	`currency` text NOT NULL,
	`unit` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `services_workspace_idx` ON `services` (`workspace_id`);--> statement-breakpoint
ALTER TABLE `quote_items` ADD `unit` text;