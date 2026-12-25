import { join } from 'node:path'

import { readMigrationFiles } from 'drizzle-orm/migrator'

export const embeddedMigrations = () => readMigrationFiles({
  migrationsFolder: join(import.meta.dirname, '../drizzle/sqlite'),
})
