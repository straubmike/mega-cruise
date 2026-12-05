/** Each level below the top gains one usable bow row when another deck is added. */
export const deckWidth = (baseWidth: number, deckCount: number, z = 0): number => baseWidth + deckCount - 1 - z;
