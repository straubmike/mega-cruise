# Mega Cruise — Game Loop, Progression & Chaos Event Design (`ionoi` Systems)

## 1. Core Design Pillars
1. **Vessel Design Classes With Hard Structural Caps (Not Endless Deck-Stamping):**
   - Start with a cramped `6×4`, 1-deck **Coastal Bucket** ferry.
   - Within a vessel class, you *can* widen the hull (`Widen`) and stamp extra decks (`+Deck`), **up to that vessel's physical ceiling** (e.g. Coastal Bucket maxes out at `8×5`, `2 decks`, `20 berths`).
   - Once you max out a vessel design's stats, you trade it in (using **Maritime Bank Loans** if needed!) to commission the next **Vessel Class**:
     - **Coastal Bucket** (`6×4, 1d` → max `8×5, 2d, 20 berths`)
     - **Budget Party Ferry** (`8×6, 2d` → max `10×7, 3d, 48 berths`)
     - **Resort Cruise Liner** (`12×8, 3d` → max `14×9, 4d, 96 berths`)
     - **Mega-Cruise Leviathan** (`16×10, 4d` → max `18×12, 6d, 180 berths`)
2. **Unlimited Bank Loans & Balance Sheet:**
   - You can **ALWAYS** take out another loan (**Harbor Credit Line**, **Shipyard Refit Mortgage**, **Offshore Casino Bond**) — zero hard bankruptcy lock, pure sink-or-float balance sheet tension!
3. **Room Zone Rules (`Per-Room` vs. `Per-Cell Area` — Sink or Float Math):**
   - **Colorized Drag-to-Zone Floor Painting:** Left-click and drag any `W×H` rectangle on the isometric deck to paint rooms/zones (no sprite art required yet!).
   - **Passenger Cabins (`per_room`):** Fixed capacity per room regardless of `2×2` or `5×5`:
     - `Single Cabin` *(Starter, `+1 passenger/room`)*
     - `Double Cabin` *(Early unlock, `+2 passengers/room`, higher fares)*
     - `Deluxe Suite` *(Late unlock, `+2 VIPs/room`, huge fares & tips)*
   - **Staff Cabins (`per_room`):**
     - `Staff Cabin` *(Starter, `+2 crew bunks/room`)* — required to house your growing crew!
   - **Food Areas (`per_cell` — progression-gated!):**
     - `Hotdog Shack` *(Starter, `2/cell`)* → `Seafood Buffet` *(Mid, `3/cell`, Busboys)* → `Michelin Restaurant` *(Late, `2/cell`, Chefs & Waiters)*
   - **Entertainment Areas (`per_cell` — progression-gated!):**
     - `Slot Floor` *(Early, unattended `2/cell`)* or `Show Lounge` *(Early, weak recorded show; Entertainer for full service)* → `Blackjack Tables` / `Grand Theater` *(specialist crew)*
   - **Utility / Ops (`per_cell`):**
     - `Ship Head / Toilet` *(Starter, `4/cell`)*, `Medical Bay` *(Mid, `4/cell`, Medics)*, `Security & Brig` *(Late, `3/cell`)*
4. **Milestone-Guided Progression & Evolving Crew/Food Chains (Levels the Learning Curve):**
   - Soft-creative milestone pacing teaches one layer at a time instead of dumping every system on Day 1.
   - **Food evolves into specialized crew:** `Hotdog Shack` *(no culinary staff needed)* → `Seafood Buffet` *(unlocks **Busboys**)* → `Fine Dining Restaurant` *(unlocks **Executive Chefs & Waiters** + Michelin chaos events!)*.
   - **Gambling evolves:** `Slot Machines` → `Blackjack Tables` *(unlocks **Dealers**)*.
   - **Shows evolve:** `Show Lounge` *(magicians, comics, singers)* → `Grand Theater` *(Entertainer required; Bartender show-bar combo)*.
   - **Drydock specialists:** **Builders** cut construction, upgrade, hull-widen, and deck-stamp prices by 8% each (24% cap); **Mechanics** repair broken service rooms in port or underway.
   - Every unlocked room, staff role, and port unlocks its own pool of absurd, news-inspired cruise events.
3. **Two-Gear Staff Management (Smart Manager + Manual Micro Perks):**
   - **Early Unlock — Smart Manager (Chief Purser AI):** Auto-dispatches janitors, medics, and dealers to the highest-priority rooms so players can focus on building, voyages, and story events.
   - **Manual Micro Perk (*"Hands-On"*):** Players who *want* to micromanage can assign a specific staff member to a specific room (e.g., *Janitor Carl → Cabin 2B*) for **+30% efficiency**, faster crisis cleanup, and bonus passenger tips.
4. **Discrete Voyage Loops (`Drydock → Sail → Dock`) + Cruise Endurance & Perpetual Casino Endgame:**
   - **Drydock (Home Port):** Place/sell rooms, widen the hull / stamp extra decks, unlock tech, hire/assign staff, pick your Cruise Length & Flag, and choose your Port(s) of Call.
   - **Pay to Upgrade Cruise Duration:** Start with quick 1-Day Coastal Loops (~30s), upgrade to 2-Day Weekend Runs (~1 min) and 4-Day Grand Voyages (~2.5 min), and finally unlock the **ENDGAME: Perpetual Casino Cruise (∞)** where guests stay permanently trapped in your floating international-waters casino until YOU click **⚓ Return to Dock**!
   - **Sail (Real-Time Cruise):** Watch funds and the 4 core passenger stats (**Happiness, Hunger, Boredom, Health**) tick as passengers use rooms, staff service/clean them, and chaotic events fire. Hit **⚓ Return to Dock** anytime to bail out early or cash out a Perpetual Casino run!
   - **Dock (Debrief):** Tally ticket fares, onboard spend, micro tips, upkeep, wages, and fines; grow Star Rating / Reputation; unlock new ports, rooms, flags, and hull widen/deck stamp options.
5. **Jam Compliance:**
   - Desktop browser game, mouse + keyboard controls, responsive window resizing via `ResizeObserver`, and locally generated Three.js geometry and materials.

---

## 2. Ship Tier & Unlock Ladder

| Tier | Ship Class | Footprint & Decks | Unlocks (Rooms, Staff, Tech & Ports) | Teaches | Signature Chaos Unlocked |
|---|---|---|---|---|---|
| **1★** | Coastal Bucket | `6×4`, 1 Deck | Basic Bunks, Snack Counter, Head (Toilet), Janitor; **Bait Bay** | Boarding, Hunger, Cleanliness, Cashflow | Clogged single toilet, Seagull snack ambush, Surprise health inspector |
| **2★** | Party Ferry | `8×6`, 2 Decks | **Smart Manager (early!)**, Slot Machines, Standard Cabin; **Spring Break Cove** | Boredom, Gambling revenue, Auto vs. Micro | Grandma glued to Slot #4 (18 hrs), **Pick-Up Artist Seminar**, Pier Runners |
| **3★** | Resort Liner | `12×8`, 3 Decks | **Seafood Buffet**, **Blackjack Table + Dealers**, Med Bay; **Duty-Free Reef** | Multi-deck scaling, Health & contagion, High-margin risk | **Discount Shrimp → Norovirus / Poop Cruise chain**, Card Counter, **Reddit Dock Crash**, Upside-Down Pineapple Doors |
| **4★** | Mega-Cruise | `16×10`, 4 Decks | **Deluxe Cabin**, Lido Pool, Security Brig; **VIP Atoll & Bermuda Run** | VIP expectations, Multi-stop itineraries, Cascading crises | Viral Influencer demands free suite, Billionaire's live shark, Rogue wave pool flood, Engine fire / Red Biohazard Bags |

---

## 3. Port Logistics, Flags of Convenience & International Waters
- **Early game:** Pick 1 nearby port per voyage (short, low risk, teaches supplies/crowds).
- **Mid/Late game:** Chain **2–3 ports** into a single multi-stop itinerary. Each port defines `crowdType`, `ticketMultiplier`, `portFee`, `chaosRating`, and regional event `tags`.
- **Flags of Convenience & False Flags (`src/sim/data/flags.ts`):**
  - **Home Port Flag (Starter):** Full wages & fees, cools **Maritime Heat**, keeps Coast Guard happy.
  - **Flag of Convenience (Tax Haven):** -25% crew wages, -22% port fees, +15% International Waters spend — builds Maritime Heat.
  - **Rogue Micronation Flag:** +35% International Waters casino/bar spend — attracts whales, sovereign citizens & pirates!
  - **False Flag ("Rusty Cargo Barge"):** Slashes port fees & unlocks hilarious Pirate/Coast Guard bluffs (e.g., pretending to be a toxic sewage barge!).
  - **Velcro Multi-Flag Locker (Unlock):** Own multiple flags and **hot-swap mid-voyage** (fly legit near port, flip offshore once you cross 12 miles into **International Waters**!).
  - **International Waters & Pirates:** Mid-leg ocean stretch unlocks boosted offshore casino revenue plus Jet-Ski Pirates, Sovereign Maritime Citizens, Midnight Dinghy Smugglers, Velcro Flag Peeling incidents, and High-Heat Maritime Tax Auditor chopper raids.

---

## 4. Decoupled Co-Dev Architecture (`src/sim/*`)
All gameplay simulation lives in pure TypeScript under `src/sim/`, independently of Three.js. Spatial rendering, walls, and pathfinding integrate through callbacks:

- `src/sim/types.ts` — Shared immutable snapshot & data types (`RoomInstance`, `StaffMember`, `PortDef`, `EventDef`, `SimSnapshot`)
- `src/sim/data/catalog.ts` — Room definitions, per-vessel hull widen/deck stamp costs, tech unlocks (including Smart Manager & Dealers)
- `src/sim/data/ports.ts` — Port map coordinates, crowd modifiers, multi-leg route data
- `src/sim/data/events.ts` — 20+ tag-gated & chain-linked chaotic cruise events
- `src/sim/GameSim.ts` — Pure simulation engine (`tick(dt)`, drydock actions, voyage lifecycle, staff dispatch + manual perk, event director)
- `src/ui/SimHud.ts` — Desktop HUD, Route Map modal, Staff Micro/Smart Manager panel, Event Choice modal, Voyage Debrief modal

### Integration Contract with Michael's Spatial/Pathfinding Layer
- `RoomInstance` stores `{ id, label, typeId, x, y, z, cleanliness, broken, assignedStaffId }` — directly keyed to `DeckManager` grid coords `(x, y, z)`.
- When pathfinding & visible guests/staff agents land, `ShipDeckScene` can read `sim.getRooms()` and `sim.getStaff()` to drive agent targets (e.g., send `Janitor Carl` to `(room.x, room.y, room.z)`).
