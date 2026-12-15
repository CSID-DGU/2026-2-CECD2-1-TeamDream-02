CREATE TABLE `forecasts` (
	`time` integer PRIMARY KEY NOT NULL,
	`predicted` real,
	`threshold` real,
	`status` text
);
--> statement-breakpoint
CREATE TABLE `measurements` (
	`id` integer PRIMARY KEY NOT NULL,
	`time` integer,
	`value` real,
	`day` real,
	`temp` real,
	`humidity` real,
	`pressure` real
);
--> statement-breakpoint
CREATE TABLE `work_schedules` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`start` text NOT NULL,
	`end` text NOT NULL,
	`days` text NOT NULL,
	`enabled` integer NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` integer,
	`updated_at` integer
);
