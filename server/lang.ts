import type { Context } from 'hono';
import { isLang, type Lang } from '../core/i18n';

/** The caller's language: the app sends X-Lang, plain API clients fall back to Accept-Language. */
export function langOf(c: Context): Lang {
  const h = c.req.header('x-lang');
  if (isLang(h)) return h;
  const first = (c.req.header('accept-language') ?? '').toLowerCase().slice(0, 2);
  return isLang(first) ? first : 'en';
}
