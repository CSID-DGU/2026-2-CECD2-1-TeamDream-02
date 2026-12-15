import {sqliteTable,integer,text,real} from 'drizzle-orm/sqlite-core'
export const schedules=sqliteTable('work_schedules',{
 id:integer().primaryKey({autoIncrement:true}),name:text().notNull(),start:text().notNull(),end:text().notNull(),days:text().notNull(),enabled:integer().notNull(),revision:integer().notNull().default(1),created_at:integer(),updated_at:integer()
})
export const samples=sqliteTable('measurements',{id:integer().primaryKey(),time:integer(),value:real(),day:real(),temp:real(),humidity:real(),pressure:real()})
export const forecasts=sqliteTable('forecasts',{time:integer().primaryKey(),predicted:real(),threshold:real(),status:text()})
