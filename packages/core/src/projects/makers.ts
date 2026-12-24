/* Filtering by who created something. Pure: the pages and the server both use it. */
export const MAKERS = ["ai", "user"] as const;
export type Maker = (typeof MAKERS)[number];
export const madeByIs = (maker: Maker | null | undefined, madeBy: string | null | undefined) =>
  !maker || (maker === "ai") === !!madeBy;
