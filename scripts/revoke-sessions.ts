/**
 * Incident response: end logins.
 *   npm run admin:revoke -- someuser     ends every login of that user
 *   npm run admin:revoke -- --all        ends every login of everybody
 * Uses the database named by GAPMAP_DB (default data/gapmap.db). In Docker:
 *   docker compose exec gapmap node_modules/.bin/tsx scripts/revoke-sessions.ts --all
 */
import { destroyAllSessions, destroyUserSessions } from '../server/sessions';

const arg = process.argv[2];
if (!arg) {
  console.error('Usage: revoke-sessions <username> | --all');
  process.exit(2);
}
const n = arg === '--all' ? destroyAllSessions() : destroyUserSessions(arg);
console.log(arg === '--all' ? `Ended ${n} login(s), everybody has to log in again.` : `Ended ${n} login(s) of ${arg}.`);
