CREATE TABLE `quote_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`quote_id` text NOT NULL,
	`version_number` integer NOT NULL,
	`currency` text NOT NULL,
	`status` text NOT NULL,
	`discount_kind` text,
	`discount_value` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`quote_id`) REFERENCES `quotes`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `quote_versions_workspace_idx` ON `quote_versions` (`workspace_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `quote_versions_number_unique` ON `quote_versions` (`quote_id`,`version_number`);
--> statement-breakpoint
DROP TABLE `quote_charges`;
--> statement-breakpoint
CREATE TABLE `quote_charges` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`quote_version_id` text NOT NULL,
	`position` integer NOT NULL,
	`label` text NOT NULL,
	`kind` text NOT NULL,
	`value` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`quote_version_id`) REFERENCES `quote_versions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `quote_charges_workspace_idx` ON `quote_charges` (`workspace_id`);
--> statement-breakpoint
CREATE INDEX `quote_charges_version_idx` ON `quote_charges` (`quote_version_id`);
--> statement-breakpoint
DROP TABLE `quote_items`;
--> statement-breakpoint
CREATE TABLE `quote_items` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`quote_version_id` text NOT NULL,
	`position` integer NOT NULL,
	`description` text NOT NULL,
	`quantity_thousandths` integer NOT NULL,
	`unit_price_minor` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`quote_version_id`) REFERENCES `quote_versions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `quote_items_workspace_idx` ON `quote_items` (`workspace_id`);
--> statement-breakpoint
CREATE INDEX `quote_items_version_idx` ON `quote_items` (`quote_version_id`);
--> statement-breakpoint
DELETE FROM `quotes`;
--> statement-breakpoint
ALTER TABLE `quotes` DROP COLUMN `currency`;
--> statement-breakpoint
ALTER TABLE `quotes` DROP COLUMN `status`;
--> statement-breakpoint
ALTER TABLE `quotes` DROP COLUMN `discount_kind`;
--> statement-breakpoint
ALTER TABLE `quotes` DROP COLUMN `discount_value`;
