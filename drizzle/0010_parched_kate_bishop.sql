CREATE TABLE `contract_document_submissions` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`contract_version_id` text NOT NULL,
	`contract_share_id` text NOT NULL,
	`file_name` text NOT NULL,
	`content_type` text NOT NULL,
	`byte_size` integer NOT NULL,
	`storage_key` text NOT NULL,
	`submitted_at` integer NOT NULL,
	`confirmed_at` integer,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`contract_version_id`) REFERENCES `contract_versions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`contract_share_id`) REFERENCES `contract_shares`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `contract_document_submissions_workspace_idx` ON `contract_document_submissions` (`workspace_id`);--> statement-breakpoint
CREATE INDEX `contract_document_submissions_version_idx` ON `contract_document_submissions` (`contract_version_id`);