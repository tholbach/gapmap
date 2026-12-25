/** Things the app (in development and test builds) or our own test scripts put on `window`. */
export {};
declare global {
  interface Window {
    __gapmap: {
      map: { getCenter(): { lng: number; lat: number } };
      items(): { qid: string }[];
      showSheet(item: unknown): void;
    };
    __xss?: number;
    __probe?: number;
    __csp: string[];
  }
}
