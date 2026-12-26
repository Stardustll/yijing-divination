/**
 * Composed server database facade bundling the SQLite WAL + Drizzle client and all 6 domain repositories.
 */
import { createDatabaseClient, type DatabaseClient, type DatabaseClientOptions } from './client.js';
import { createAdminRepo, type AdminRepo } from './repos/admin-repo.js';
import { createAiRepo, type AiRepo } from './repos/ai-repo.js';
import { createAuthRepo, type AuthRepo } from './repos/auth-repo.js';
import { createReadingsRepo, type ReadingsRepo } from './repos/readings-repo.js';
import { createStrategyRepo, type StrategyRepo } from './repos/strategy-repo.js';
import { createSyncRepo, type SyncRepo } from './repos/sync-repo.js';

export * from './client.js';
export * from './migrate-v1.js';
export * as schema from './schema/index.js';

export interface ServerDatabase {
  client: DatabaseClient;
  strategies: StrategyRepo;
  readings: ReadingsRepo;
  ai: AiRepo;
  auth: AuthRepo;
  sync: SyncRepo;
  admin: AdminRepo;
  close: () => void;
}

/**
 * Initialize the full server database (SQLite WAL + Drizzle ORM + auto v1.4.3 migrator + keyring + repositories).
 *
 * @param options Database path, keyring toggle, and optional explicit master key.
 * @returns Fully wired `ServerDatabase`.
 */
export function createServerDatabase(options: DatabaseClientOptions = {}): ServerDatabase {
  const client = createDatabaseClient(options);
  const strategies = createStrategyRepo(client);
  const readings = createReadingsRepo(client, strategies);
  const ai = createAiRepo(client);
  const auth = createAuthRepo(client, strategies, readings);
  const sync = createSyncRepo(client, strategies);
  const admin = createAdminRepo(client, { authRepo: auth, aiRepo: ai, strategyRepo: strategies });

  return {
    client,
    strategies,
    readings,
    ai,
    auth,
    sync,
    admin,
    close: () => client.close()
  };
}
