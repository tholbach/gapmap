import { I18nError } from '../core/i18n';
import { COMMONS_API } from './wikis';
import { whoami } from './mediawiki';
import { accessTokenFor, hasTokens } from './tokens';

/**
 * Whose token an upload uses.
 *
 * Normally the one of the person who is logged in: the access they gave GapMap at the Wikimedia login (see tokens.ts).
 * It belongs to exactly that account, so the author of every upload is that account.
 *
 * For development there is a second way: the developer's personal ("owner-only") token from WM_ACCESS_TOKEN. It belongs to
 * ONE account, so only a person logged in as that account may use it, and it is never used in production.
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

/** The developer token and the account it belongs to, or null (never in production, and only when set). */
async function devAccess(): Promise<UploadAccess | null> {
  const token = process.env.WM_ACCESS_TOKEN?.trim();
  if (!token || process.env.NODE_ENV === 'production') return null;
  const account = await ownerAccount(token);
  return account ? { token, account } : null;
}

/**
 * The access this user may upload with, or null when uploads are not available to them. The developer token is used
 * only for the account it belongs to; everyone else uses their own stored access. Throws a readable error for a
 * developer setup where somebody else is logged in (explain: true).
 */
export async function uploadAccess(user: string | null, opts: { explain?: boolean } = {}): Promise<UploadAccess | null> {
  if (!user || !uploadsEnabled()) return null;
  const own = await accessTokenFor(user);                       // first the person's own access: the developer token is not even asked then
  if (own) return { token: own, account: user };
  const dev = await devAccess();
  if (dev && norm(dev.account) === norm(user)) return dev;
  if (dev && opts.explain) throw new I18nError('srv.uploadOtherAccount', { account: dev.account });
  return null;
}

/** May this person upload right now? Cheap: no renewal of tokens, so it can be asked on every page load. */
export async function canUpload(user: string | null): Promise<boolean> {
  if (!user || !uploadsEnabled()) return false;
  if (hasTokens(user)) return true;
  const dev = await devAccess();
  return !!dev && norm(dev.account) === norm(user);
}
