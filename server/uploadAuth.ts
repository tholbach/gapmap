import { I18nError } from '../core/i18n';
import { COMMONS_API } from './wikis';
import { whoami } from './mediawiki';

/**
 * Whose token an upload uses.
 *
 * For now there is one way: the developer's personal ("owner-only") token from WM_ACCESS_TOKEN. It belongs to ONE
 * Wikimedia account, so only a person logged in as that account may use it, and it is never used in production. Later,
 * every person's own token from the Wikimedia login takes this place (SECURITY.md lists how it must be stored).
 */
export interface UploadAccess { token: string; account: string }

const norm = (s: string) => s.replace(/_/g, ' ').trim().toLowerCase();
let cachedAccount: { token: string; account: string | null; at: number } | null = null;

async function ownerAccount(token: string): Promise<string | null> {
  if (cachedAccount && cachedAccount.token === token && Date.now() - cachedAccount.at < 10 * 60_000) return cachedAccount.account;
  const account = await whoami(COMMONS_API, token).catch(() => null);
  cachedAccount = { token, account, at: Date.now() };
  return account;
}

export const uploadsEnabled = () => process.env.UPLOADS_ENABLED !== '0';

/** The access this user may upload with, or null when uploads are not available to them. Throws a readable error for "wrong account". */
export async function uploadAccess(user: string | null, opts: { explain?: boolean } = {}): Promise<UploadAccess | null> {
  if (!user || !uploadsEnabled()) return null;
  const token = process.env.WM_ACCESS_TOKEN?.trim();
  if (!token || process.env.NODE_ENV === 'production') return null;        // the developer token never runs on a real server
  const account = await ownerAccount(token);
  if (!account) return null;
  if (norm(account) !== norm(user)) {
    if (opts.explain) throw new I18nError('srv.uploadOtherAccount', { account });
    return null;
  }
  return { token, account };
}
