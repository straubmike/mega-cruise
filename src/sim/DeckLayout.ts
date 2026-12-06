import type { RoomInstance } from '@/sim/types';

export const STERN_BALCONY_ROWS = 1;
export const STERN_BALCONY_VERSION = 2;

/** Width is the top deck's core length; every level below gains one stern row. */
export const sternExtension = (decks: number, z: number, rows = STERN_BALCONY_ROWS): number => rows * Math.max(0, decks - 1 - z);
export const deckWidth = (width: number, decks: number, z: number): number => width + sternExtension(decks, z);
/** Integer column alignment, independent of the original slanted front facade. */
export const deckColumnOffsetX = (z: number): number => z * STERN_BALCONY_ROWS;
export const gangwayX = (width: number, decks: number, z = 0): number => Math.floor(width / 2) + sternExtension(decks, z);

export function savedSternBalconyRows(save: Record<string, unknown>): number {
  return typeof save.sternBalconyRows === 'number' ? save.sternBalconyRows : save.sternBalconyVersion === 1 ? 2 : 0;
}

export function translateDeckRooms(rooms: readonly RoomInstance[], shift: (z: number) => number): RoomInstance[] {
  return rooms.map(room => {
    const dx = shift(room.z);
    return { ...room, x: room.x + dx, cells: room.cells.map(cell => ({ ...cell, x: cell.x + dx })) };
  });
}
