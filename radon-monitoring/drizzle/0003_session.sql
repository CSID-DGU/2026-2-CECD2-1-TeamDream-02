CREATE TABLE `admin_sessions` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `last_data` (
	`id` integer PRIMARY KEY NOT NULL,
	`time` integer NOT NULL,
	`json` text NOT NULL
);
