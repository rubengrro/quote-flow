ALTER TABLE `contract_shares` ADD `expires_at` integer;--> statement-breakpoint
ALTER TABLE `contract_shares` ADD `access_key_hash` text;--> statement-breakpoint
ALTER TABLE `quote_shares` ADD `expires_at` integer;--> statement-breakpoint
ALTER TABLE `quote_shares` ADD `access_key_hash` text;