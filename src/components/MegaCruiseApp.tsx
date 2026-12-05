'use client';

import { useEffect, useRef } from 'react';
import type { HudIconName } from '@/ui/hudIcons';

function HudIcon({ name }: { name: HudIconName }) {
  return <svg className="hud-icon" viewBox="0 0 24 24" aria-hidden="true"><use href={`/hud/icons.svg#${name}`} /></svg>;
}

export function MegaCruiseApp() {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let cancelled = false;
    let instance: { getPhaserGame: () => { destroy: (removeCanvas: boolean) => void } } | null = null;

    void import('@/core/Game')
      .then(({ Game }) => {
        if (cancelled || !containerRef.current) return;
        instance = new Game(containerRef.current);
      })
      .catch((err) => {
        console.error('Mega Cruise Phaser boot failed:', err);
      });

    return () => {
      cancelled = true;
      if (instance) {
        instance.getPhaserGame().destroy(true);
        instance = null;
      }
      container.innerHTML = '';
    };
  }, []);

  return (
    <>
      {/* FULL-BLEED ISOMETRIC OCEAN & LIVING SHIP VIEWPORT */}
      <main id="viewport">
        <div id="game-container" ref={containerRef} />
      </main>

      {/* FLOATING TOP TELEMETRY BAR */}
      <header id="topbar">
        <div className="top-cluster">
          <div className="brand" aria-label="Mega Cruise">
            <svg className="brand-logo" viewBox="0 0 164 49" aria-hidden="true"><image href="/hud/wordmark.svg" width="164" height="49" /></svg>
          </div>
          <button
            type="button"
            className="top-menu-btn cash-tint"
            id="top-btn-finance"
            title="Money, Loans & Profit History"
          >
            <span id="top-funds">$10,000</span>
            <span id="top-debt-tag" className="mini-tag" style={{ display: 'none' }} />
            <span className="caret">▾</span>
          </button>
          <button
            type="button"
            className="top-menu-btn gold-tint"
            id="top-btn-shipyard"
            title="Ship Upgrades: Widen Hull, Add Decks, Buy Bigger Ships & Tier Unlocks"
          >
            <HudIcon name="trophy" /><span id="top-ship-class">Upgrades (★)</span>
            <span className="caret">▾</span>
          </button>
          <button
            type="button"
            className="top-menu-btn"
            id="top-btn-crew"
            title="Crew: Hire, Station & Smart Manager"
          >
            <HudIcon name="crew" /><span id="top-crew-pill">0/0</span>
            <span className="caret">▾</span>
          </button>
          <button
            type="button"
            className="top-menu-btn"
            id="top-btn-voyage"
            title="Route: Ports of Call & Cruise Length"
          >
            <HudIcon name="port" /><span id="top-route-pill">PortMiami</span>
            <span className="caret">▾</span>
          </button>
          <button
            type="button"
            className="top-menu-btn"
            id="top-btn-flags"
            title="Ship Flags & International Waters Rules"
          >
            <HudIcon name="flag" /><span id="top-flag-pill">Flags</span>
            <span className="caret">▾</span>
          </button>
          <span className="intl-badge" id="top-intl-pill" style={{ display: 'none' }}>
            🌊 INTL
          </span>
        </div>

        <div className="top-cluster needs-cluster">
          <div className="need-chip" title="Passenger Happiness">
            <div className="need-head">
              <span>Happy</span>
              <span id="stat-happiness-val">78%</span>
            </div>
            <div className="need-bar">
              <div id="stat-happiness-fill" className="need-fill good" style={{ width: '78%' }} />
            </div>
          </div>
          <div className="need-chip" title="Passenger Hunger / Fed">
            <div className="need-head">
              <span>Fed</span>
              <span id="stat-hunger-val">82%</span>
            </div>
            <div className="need-bar">
              <div id="stat-hunger-fill" className="need-fill good" style={{ width: '82%' }} />
            </div>
          </div>
          <div className="need-chip" title="Passenger Entertainment / Fun">
            <div className="need-head">
              <span>Fun</span>
              <span id="stat-boredom-val">76%</span>
            </div>
            <div className="need-bar">
              <div id="stat-boredom-fill" className="need-fill good" style={{ width: '76%' }} />
            </div>
          </div>
          <div className="need-chip" title="Passenger Health">
            <div className="need-head">
              <span>Health</span>
              <span id="stat-health-val">88%</span>
            </div>
            <div className="need-bar">
              <div id="stat-health-fill" className="need-fill good" style={{ width: '88%' }} />
            </div>
          </div>
          <div className="need-chip guest-chip" title="Guests aboard / Passenger berths">
            <div className="need-head">
              <span>Guests</span>
              <span id="top-passengers">0/24</span>
            </div>
            <div className="need-bar">
              <div id="stat-guests-fill" className="need-fill good" style={{ width: '0%' }} />
            </div>
          </div>
          <span className="phase-pill pax-pill" id="top-rep" title="Ship Reputation">
            1★
          </span>
        </div>

        <div className="top-cluster voyage-cluster">
          <span id="top-phase-pill" className="phase-pill drydock">DRYDOCK</span>
          <div id="voyage-progress-wrap">
            <div id="voyage-progress-fill" />
          </div>
          <div id="speed-controls">
            <button type="button" id="btn-speed-0" title="Pause (Space)">⏸</button>
            <button type="button" id="btn-speed-1" className="active" title="1x Speed (1)">1x</button>
            <button type="button" id="btn-speed-2" title="2x Speed (2)">2x</button>
          </div>
          <button type="button" id="btn-return-now" title="Return to Home Pier Drydock">
            ⚓ Return to Dock
          </button>
          <button type="button" id="btn-sail"><HudIcon name="sail" />Set Sail!</button>
          <button type="button" id="btn-flip-view" className="icon-pill-btn" aria-label="Flip ship view" aria-pressed="true" title="Ship faces left. Flip to face right."><HudIcon name="flip" />Flip view</button>
          <button type="button" id="btn-mute" className="icon-pill-btn" aria-label="Mute ship sound effects" aria-pressed="false" title="Toggle Ship Sound Effects"><HudIcon name="sound" /></button>
          <button type="button" id="btn-reset-ship" className="icon-pill-btn" aria-label="Start a fresh ship" title="Start a Fresh Blank Ship (Clears Save)"><HudIcon name="reset" /></button>
          <button type="button" id="top-btn-settings" className="icon-pill-btn" aria-label="Settings" title="Settings" aria-expanded="false" aria-controls="top-drawer"><HudIcon name="settings" /></button>
        </div>
      </header>

      {/* ALWAYS-VISIBLE MANAGEMENT READOUT: provided capacity versus what this ship needs. */}
      <section id="operations-hud" aria-label="Ship readiness">
        <div className="ops-metric primary" title="Passengers aboard / available berths">
          <span>Passengers</span><strong id="ops-passengers">0 / 0</strong>
        </div>
        <div className="ops-metric" id="ops-restrooms-card" title="Restroom service provided / required">
          <span>Restrooms</span><strong id="ops-restrooms">0 / 0 required</strong>
        </div>
        <div className="ops-metric" id="ops-food-card" title="Food service provided / required">
          <span>Food service</span><strong id="ops-food">0 / 0 required</strong>
        </div>
        <div className="ops-metric" id="ops-fun-card" title="Entertainment provided / required">
          <span>Entertainment</span><strong id="ops-fun">0 / 0 required</strong>
        </div>
        <button type="button" className="ops-metric" id="ops-crew-card" title="Open crew management">
          <span>Staff coverage</span><strong id="ops-crew">0 / 0 required</strong>
        </button>
      </section>

      {/* LIVE SHIP POSITION / VOYAGE TRACKER STRIP (Always shows where your boat is!) */}
      <div id="voyage-tracker" className="voyage-tracker">
        <div className="vt-head">
          <span className="vt-status"><HudIcon name="anchor" /><span id="vt-status">In Drydock at Pier 9</span></span>
          <span id="vt-dest" className="vt-dest">Next: Bait Bay (1 Day)</span>
        </div>
        <div className="vt-map-wrap">
          <svg
            id="vt-map"
            className="vt-map"
            viewBox="0 0 100 20"
            preserveAspectRatio="none"
            aria-hidden="true"
          />
        </div>
      </div>

      {/* COMPACT LEFT PROGRESSION & SHIP UPGRADE RAIL (Always shows boat upgrade path, next upgrade & achievements!) */}
      <aside id="left-rail" className="left-rail">
        <div className="rail-head">
          <span>SHIP PROGRESS</span>
          <button type="button" id="btn-toggle-rail" className="rail-collapse-btn" aria-label="Collapse ship progress" title="Collapse/Expand Panel">▲</button>
        </div>
        <div id="left-rail-body" className="left-rail-body" />
      </aside>
      <button type="button" id="btn-expand-rail" className="rail-expand-fab" title="Show Ship Progress Panel" style={{ display: 'none' }}>
        ▶ Ship &amp; Goals
      </button>

      {/* TOP POPOVER DRAWER */}
      <div id="top-drawer" className="floating-drawer top-drawer" aria-hidden="true" />

      {/* TOP-RIGHT ONI OVERLAYS & LIVE DECK BLUEPRINT MINIMAP */}
      <aside id="minimap-panel" className="minimap-panel">
        <div className="minimap-head">
          <span>DECK MAP &amp; OVERLAYS</span>
          <span className="minimap-hint" title="Press O to cycle overlays">O</span>
        </div>
        <div className="overlay-bar" id="overlay-bar">
          <button type="button" className="ov-btn active" data-overlay="normal" aria-label="Standard view" title="Standard View"><HudIcon name="eye" /></button>
          <button type="button" className="ov-btn" data-overlay="view" aria-label="Ocean view overlay" title="Ocean View & Prestige (+25% Cabin Fare on hull edges!)"><HudIcon name="layers" /></button>
          <button type="button" className="ov-btn" data-overlay="noise" aria-label="Noise overlay" title="Noise (dB) — walls block noise from Casinos/Theaters!"><HudIcon name="sound" /></button>
          <button type="button" className="ov-btn" data-overlay="hygiene" aria-label="Hygiene overlay" title="Hygiene & Smell — walls block toilet & galley odor!"><HudIcon name="hygiene" /></button>
          <button type="button" className="ov-btn" data-overlay="flow" aria-label="Hallway flow overlay" title="Hallway Flow & Crew Health"><HudIcon name="flow" /></button>
        </div>
        <div id="minimap-body" className="minimap-body" />
      </aside>

      {/* FLOATING SELECTED-ROOM INSPECTOR (positioned cleanly below Minimap when a room is selected) */}
      <div id="room-inspector" className="room-inspector" aria-hidden="true" />

      {/* ACHIEVEMENT UNLOCK CELEBRATION BANNER */}
      <div id="achievement-banner" className="achievement-banner" />

      {/* FLOATING TOAST */}
      <div id="hud-toast" className="toast" />

      {/* ACTIVE TOOL PILL */}
      <div id="active-tool-pill" className="active-tool-pill">
        <span id="active-tool-text" />
        <button type="button" id="active-tool-cancel" className="active-tool-cancel" style={{ display: 'none' }} title="Cancel (Esc)">
          ✕ Cancel
        </button>
      </div>

      {/* BOTTOM POP-UP SUBMENU */}
      <div id="bottom-drawer" className="floating-drawer bottom-drawer" aria-hidden="true" />

      <div className="hud-compass" role="img" aria-label="North"><span>N</span></div>

      {/* FLOATING BOTTOM BUILD TOOLBAR (Purely Tools, Room Zones & Deck Floor!) */}
      <footer id="bottom-dock">
        <div className="dock-group dock-tools">
          <button type="button" className="dock-btn active" id="dock-tool-select" title="Select / Inspect Room (Esc)">
            <HudIcon name="select" />
            <span className="dock-lbl">Select</span>
          </button>
          <button type="button" className="dock-btn" id="dock-tool-wall" title="Two-Click Orthogonal Walls (Shift+Click to delete)">
            <HudIcon name="wall" />
            <span className="dock-lbl">Wall</span>
          </button>
          <button type="button" className="dock-btn" id="dock-tool-door" title="Doors — click an edge to place a cabin door (walkable; still separates rooms)">
            <HudIcon name="door" />
            <span className="dock-lbl">Doors</span>
          </button>
          <button type="button" className="dock-btn" id="dock-tool-hallway" title="Hallway Zone — paint free walkways so guests and crew can route between rooms">
            <span className="dock-ico">🚶</span>
            <span className="dock-lbl">Hall</span>
          </button>
          <button type="button" className="dock-btn" id="dock-tool-demolish" title="Clear Walls, Doors, or Rooms">
            <HudIcon name="clear" />
            <span className="dock-lbl">Clear</span>
          </button>
          <button type="button" className="dock-btn" id="dock-tool-copy" title="Copy zones — drag a box to grab whole zones + walls/doors (Ctrl+C)">
            <span className="dock-ico">📋</span>
            <span className="dock-lbl">Copy</span>
          </button>
          <button type="button" className="dock-btn" id="dock-tool-paste" title="Paste the copied zones at the hovered tile (Ctrl+V)">
            <span className="dock-ico">📥</span>
            <span className="dock-lbl">Paste</span>
          </button>
        </div>

        <div className="dock-divider" />

        <nav className="dock-group dock-categories" aria-label="Build Room Zones">
          <button type="button" className="dock-btn" data-bottom-menu="cabins">
            <HudIcon name="cabins" />
            <span className="dock-lbl">Cabins</span>
          </button>
          <button type="button" className="dock-btn" data-bottom-menu="food">
            <HudIcon name="food" />
            <span className="dock-lbl">Food</span>
          </button>
          <button type="button" className="dock-btn" data-bottom-menu="fun">
            <HudIcon name="fun" />
            <span className="dock-lbl">Fun</span>
          </button>
          <button type="button" className="dock-btn" data-bottom-menu="ops">
            <HudIcon name="settings" />
            <span className="dock-lbl">Utilities</span>
          </button>
        </nav>

        <div className="dock-divider" />

        <div className="dock-group dock-deck">
          <button type="button" className="deck-step-btn" id="dock-deck-down" title="Lower Deck (Q)">▼</button>
          <div className="deck-readout">
            <strong id="dock-deck-num">Deck 1/1</strong>
            <span id="dock-deck-size">10×6</span>
          </div>
          <button type="button" className="deck-step-btn" id="dock-deck-up" title="Upper Deck (E)">▲</button>
        </div>
      </footer>

      {/* CLICKABLE LIVE CAPTAIN'S LOG TICKER */}
      <button type="button" id="live-ticker" className="live-ticker" title="Click to open Captain's Log" />

      {/* STORY EVENT & VOYAGE DEBRIEF MODALS */}
      <div id="modal-overlay" className="modal-overlay" />
    </>
  );
}
