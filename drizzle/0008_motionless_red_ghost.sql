CREATE TABLE `contract_signatures` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`contract_version_id` text NOT NULL,
	`contract_share_id` text NOT NULL,
	`signer_name` text NOT NULL,
	`signer_email` text NOT NULL,
	`signature` text NOT NULL,
	`confirmation_statement` text NOT NULL,
	`signed_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`contract_version_id`) REFERENCES `contract_versions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`contract_share_id`) REFERENCES `contract_shares`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `contract_signatures_workspace_idx` ON `contract_signatures` (`workspace_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `contract_signatures_version_unique` ON `contract_signatures` (`contract_version_id`);