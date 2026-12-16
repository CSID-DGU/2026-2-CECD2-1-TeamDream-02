import {sqliteTable,integer,text,real} from 'drizzle-orm/sqlite-core'
export const schedules=sqliteTable('work_schedules',{
 id:integer().primaryKey({autoIncrement:true}),name:text().notNull(),start:text().notNull(),end:text().notNull(),days:text().notNull(),enabled:integer().notNull(),revision:integer().notNull().default(1),created_at:integer(),updated_at:integer()
})
export const samples=sqliteTable('measurements',{id:integer().primaryKey(),time:integer(),value:real(),day:real(),temp:real(),humidity:real(),pressure:real()})
export const forecasts=sqliteTable('forecasts',{time:integer().primaryKey(),predicted:real(),threshold:real(),status:text()})
// 운전 제어 (0001): 현재 설정 1행, 수동 지시, 변경 이력
export const controlSettings=sqliteTable('control_settings',{
 id:integer().primaryKey(),mode:text().notNull(),target:real().notNull(),min_run:integer().notNull(),min_off:integer().notNull(),revision:integer().notNull().default(1),updated_at:integer().notNull(),margin:real().notNull().default(20)
})
export const controlCommands=sqliteTable('control_commands',{
 id:integer().primaryKey({autoIncrement:true}),state:text().notNull(),start:integer().notNull(),end:integer().notNull(),created_at:integer().notNull(),cancelled_at:integer()
})
export const controlLog=sqliteTable('control_log',{id:integer().primaryKey({autoIncrement:true}),time:integer().notNull(),action:text().notNull(),detail:text()})
// 현장 보드 연동 (0002): 보드가 받아 간 지시, 보드의 처리 결과
export const boardCommands=sqliteTable('board_commands',{id:integer().primaryKey({autoIncrement:true}),time:integer().notNull(),mode:text().notNull(),fan:integer(),source:text().notNull()})
export const boardAcks=sqliteTable('board_acks',{id:integer().primaryKey({autoIncrement:true}),command_id:text().notNull(),result:text().notNull(),lamp1:integer(),lamp2:integer(),at_ms:integer(),received_at:integer().notNull()})
// 관리자 로그인 (0003): 토큰은 해시로만 저장. 마지막 수신 자료는 수신처 장애와 재시작에 대비해 보관
export const adminSessions=sqliteTable('admin_sessions',{token_hash:text().primaryKey(),created_at:integer().notNull(),expires_at:integer().notNull()})
export const lastData=sqliteTable('last_data',{id:integer().primaryKey(),time:integer().notNull(),json:text().notNull()})
