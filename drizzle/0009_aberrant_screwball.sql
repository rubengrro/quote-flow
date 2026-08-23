CREATE TABLE `contract_change_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`contract_version_id` text NOT NULL,
	`contract_share_id` text NOT NULL,
	`message` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`contract_version_id`) REFERENCES `contract_versions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`contract_share_id`) REFERENCES `contract_shares`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `contract_change_requests_workspace_idx` ON `contract_change_requests` (`workspace_id`);--> statement-breakpoint
CREATE INDEX `contract_change_requests_version_idx` ON `contract_change_requests` (`contract_version_id`);