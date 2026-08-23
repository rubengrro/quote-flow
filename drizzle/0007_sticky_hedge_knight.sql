CREATE TABLE `contract_shares` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`contract_version_id` text NOT NULL,
	`token` text NOT NULL,
	`created_at` integer NOT NULL,
	`revoked_at` integer,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`contract_version_id`) REFERENCES `contract_versions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `contract_shares_token_unique` ON `contract_shares` (`token`);--> statement-breakpoint
CREATE INDEX `contract_shares_workspace_idx` ON `contract_shares` (`workspace_id`);--> statement-breakpoint
CREATE INDEX `contract_shares_version_idx` ON `contract_shares` (`contract_version_id`);--> statement-breakpoint
ALTER TABLE `contract_versions` ADD `sent_at` integer;