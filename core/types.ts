export interface ImageProp { id: string; label: string; }

/** Photo-related Wikidata properties a campaign can require. */
export const IMAGE_PROPS: ImageProp[] = [
  { id: 'P18', label: 'Image' },
  { id: 'P3451', label: 'Night view' },
  { id: 'P8592', label: 'Aerial view' },
  { id: 'P5775', label: 'Interior view' },
  { id: 'P7561', label: 'Category for the view' },
  { id: 'P154', label: 'Logo' },
  { id: 'P1442', label: 'Image of grave' },
];

export interface Campaign {
  slug: string;
  /** The opening word of the campaign's address: c, of or in (see core/links.ts). Default c. */
  prefix?: 'c' | 'of' | 'in';
  title: string;
  description: string;
  sparql: string;
  /** Wikidata properties that must be filled for an item to count as done. */
  props: string[];
  /** Fallback map position when the user has no GPS. */
  start: { lat: number; lon: number; zoom: number };
  /** Commons categories added to every upload of this campaign (names without the "Category:" prefix). */
  categories?: string[];
  owner?: string;
  /**
   * Where the map opens. 'data' (the default): so that every place is visible. 'view': exactly the `start` view the organizer chose.
   * Visitors who share their location start at their own position in both cases.
   */
  startMode?: 'data' | 'view';
  /** A Wikimedia Commons file (name without "File:") shown as the campaign's face: on lists, in the welcome card, in shared links. */
  cover?: string;
  /**
   * 'private' maps are visible to their owner only. 'unlisted' campaigns open for anyone with the link but are not listed on
   * the site and are kept out of search engines. Everything else (no value, or 'public') is a listed public campaign.
   */
  visibility?: 'public' | 'unlisted' | 'private';
  /** Hand-picked Wikidata items (Q-ids), added to whatever the query returns. */
  items?: string[];
}

export interface Item {
  qid: string;
  label: string;
  lat: number;
  lon: number;
  /** property id -> commons file name (only filled ones) */
  have: Record<string, string>;
}
