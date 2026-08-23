CREATE TABLE `quote_template_charges` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`template_id` text NOT NULL,
	`position` integer NOT NULL,
	`label` text NOT NULL,
	`category` text NOT NULL,
	`kind` text NOT NULL,
	`value` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`template_id`) REFERENCES `quote_templates`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `quote_template_charges_workspace_idx` ON `quote_template_charges` (`workspace_id`);--> statement-breakpoint
CREATE INDEX `quote_template_charges_template_idx` ON `quote_template_charges` (`template_id`);--> statement-breakpoint
CREATE TABLE `quote_template_items` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`template_id` text NOT NULL,
	`position` integer NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`unit` text,
	`quantity_thousandths` integer NOT NULL,
	`unit_price_minor` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`template_id`) REFERENCES `quote_templates`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `quote_template_items_workspace_idx` ON `quote_template_items` (`workspace_id`);--> statement-breakpoint
CREATE INDEX `quote_template_items_template_idx` ON `quote_template_items` (`template_id`);--> statement-breakpoint
CREATE TABLE `quote_templates` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`name` text NOT NULL,
	`title` text NOT NULL,
	`currency` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `quote_templates_workspace_idx` ON `quote_templates` (`workspace_id`);--> statement-breakpoint
ALTER TABLE `quote_charges` ADD `category` text;--> statement-breakpoint
ALTER TABLE `tax_presets` ADD `category` text DEFAULT 'tax' NOT NULL;