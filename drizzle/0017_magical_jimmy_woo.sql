CREATE TABLE `workspace_branding` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`name` text NOT NULL,
	`logo_key` text,
	`primary_color` text NOT NULL,
	`accent_color` text NOT NULL,
	`typography` text NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_branding_workspace_id_unique` ON `workspace_branding` (`workspace_id`);--> statement-breakpoint
CREATE INDEX `workspace_branding_workspace_idx` ON `workspace_branding` (`workspace_id`);--> statement-breakpoint
ALTER TABLE `contract_versions` ADD `brand_name` text;--> statement-breakpoint
ALTER TABLE `contract_versions` ADD `brand_logo_key` text;--> statement-breakpoint
ALTER TABLE `contract_versions` ADD `brand_primary_color` text;--> statement-breakpoint
ALTER TABLE `contract_versions` ADD `brand_accent_color` text;--> statement-breakpoint
ALTER TABLE `contract_versions` ADD `brand_typography` text;--> statement-breakpoint
ALTER TABLE `quote_versions` ADD `brand_name` text;--> statement-breakpoint
ALTER TABLE `quote_versions` ADD `brand_logo_key` text;--> statement-breakpoint
ALTER TABLE `quote_versions` ADD `brand_primary_color` text;--> statement-breakpoint
ALTER TABLE `quote_versions` ADD `brand_accent_color` text;--> statement-breakpoint
ALTER TABLE `quote_versions` ADD `brand_typography` text;