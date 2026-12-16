CREATE TABLE `board_acks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`command_id` text NOT NULL,
	`result` text NOT NULL,
	`lamp1` integer,
	`lamp2` integer,
	`at_ms` integer,
	`received_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `board_commands` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`time` integer NOT NULL,
	`mode` text NOT NULL,
	`fan` integer,
	`source` text NOT NULL
);
