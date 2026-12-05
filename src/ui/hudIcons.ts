/** Shared, resolution-independent artwork for the React shell and live HUD. */
export type HudIconName =
  | 'trophy' | 'crew' | 'port' | 'flag' | 'sail' | 'sound' | 'muted'
  | 'reset' | 'settings' | 'anchor' | 'ship' | 'select' | 'wall' | 'door'
  | 'stairs' | 'clear' | 'cabins' | 'food' | 'fun' | 'eye' | 'layers' | 'hygiene'
  | 'flow' | 'wrench' | 'star' | 'gift' | 'log' | 'chat'
  | 'boat-starter' | 'boat-party' | 'boat-liner' | 'boat-mega';

export function hudIconMarkup(name: HudIconName): string {
  return `<svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><use href="/hud/icons.svg#${name}" /></svg>`;
}
