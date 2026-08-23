PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_quote_charges` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`quote_version_id` text NOT NULL,
	`position` integer NOT NULL,
	`label` text NOT NULL,
	`category` text DEFAULT 'tax' NOT NULL,
	`kind` text NOT NULL,
	`value` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`quote_version_id`) REFERENCES `quote_versions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_quote_charges`("id", "workspace_id", "quote_version_id", "position", "label", "category", "kind", "value", "created_at") SELECT "id", "workspace_id", "quote_version_id", "position", "label", coalesce("category", 'tax'), "kind", "value", "created_at" FROM `quote_charges`;--> statement-breakpoint
DROP TABLE `quote_charges`;--> statement-breakpoint
ALTER TABLE `__new_quote_charges` RENAME TO `quote_charges`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `quote_charges_workspace_idx` ON `quote_charges` (`workspace_id`);--> statement-breakpoint
CREATE INDEX `quote_charges_version_idx` ON `quote_charges` (`quote_version_id`);--> statement-breakpoint
ALTER TABLE `quote_templates` ADD `summary` text;--> statement-breakpoint
ALTER TABLE `quote_templates` ADD `timeline` text;--> statement-breakpoint
ALTER TABLE `quote_templates` ADD `terms` text;--> statement-breakpoint
ALTER TABLE `quote_versions` ADD `summary` text;--> statement-breakpoint
ALTER TABLE `quote_versions` ADD `timeline` text;--> statement-breakpoint
ALTER TABLE `quote_versions` ADD `terms` text;