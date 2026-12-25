/**
 * The languages a photo description can be written in. These are the codes of the language templates Commons knows
 * ({{en|1=...}}), so a description can never end up in a template that does not exist. Names are not stored here:
 * the browser knows them (Intl.DisplayNames), in the language of the reader and in the language itself.
 */
export const DESCRIPTION_LANGS = [
  'en', 'es', 'de', 'fr', 'it', 'pt', 'ca', 'gl', 'eu', 'oc', 'ast', 'an', 'nl', 'pl', 'cs', 'sk', 'sl', 'hr', 'sr', 'bs', 'bg', 'mk',
  'ru', 'uk', 'be', 'ro', 'hu', 'el', 'tr', 'sq', 'sv', 'da', 'nb', 'nn', 'fi', 'et', 'lv', 'lt', 'is', 'ga', 'cy', 'eo', 'la',
  'ar', 'he', 'fa', 'ur', 'hi', 'bn', 'ta', 'te', 'ml', 'zh', 'ja', 'ko', 'vi', 'th', 'id', 'ms', 'tl', 'sw', 'af',
] as const;

const SET = new Set<string>(DESCRIPTION_LANGS);
export const isDescriptionLang = (v: unknown): v is string => typeof v === 'string' && SET.has(v);

/** One description for a language. A file page can carry several, one per language. */
export interface Description { lang: string; text: string }
export const MAX_DESCRIPTIONS = 6;
