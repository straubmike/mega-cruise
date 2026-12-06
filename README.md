# Mega Cruise

**Next.js (App Router) + Three.js + TypeScript** cruise-ship management game, with a fully modeled 3D ship and an orthographic miniature view.

## What's in this build

- Own multiple ships: Purchase button in Ship Upgrades to keep your current boats, or trade in the active boat as before. Each purchase fills a separate drydock berth and adds another empty berth. The boat selector at the bottom of Ship Progress activates one boat and moves the camera to it. Switch in drydock; only the active boat operates. Each boat retains its rooms, crew, hull upgrades, walls, doors, and stairs across switching and save/reload.

- Curved 3D hull, stacked deck cutaways, furnished rooms, real shadows, animated ocean and dock, and instanced walking passengers and crew.
- Tier 2 Waterslide Park in Entertainment: click to place one fixed 5 × 6 attraction on the top deck ($12,300 before Builder discounts). It cannot resize or merge; R turns the complete footprint to 6 × 5 when space is clear. Guests queue at the entrance, climb the modeled steps, sit down and ride all four slides, then exit the runouts and return along the perimeter. Each enclosed tube has two clear acrylic viewing spans revealing flowing water and full-size reclined riders. The first crew member assigned to a park stands at the tower; additional assigned crew stand beside the runouts. Entertainers can be assigned to parks. Construction previews, rotation, copying and saves share the same layout. Remove the park before adding another deck. Older parks convert in place when space permits; blocked conversions refund their construction value without overwriting neighboring rooms.
- Waterslide water flows through enclosed tubes and open flumes, with a continuous stream and animation phase across their outlet joins. Moving foam, surface ripples and falling splash droplets share GPU animation, keeping parks and construction previews moving without rebuilding room geometry each frame.
- Every park includes two private changing cubicles beside the blue slide and stair entrance. Guests queue for a free cubicle, change into swimwear behind its curtain, then use the slides or pool. They change back before visiting other rooms. Place additional Changing Rooms from Entertainment beside standalone pools. Workers service pools from dry perimeter tiles and never walk through the water.
- Pool and Pool Deck are separate Entertainment tools. Pool starts at 1 tile and grows by dragging or painting, with a smooth blue marine liner, animated water, perimeter coping and access ladders. Pool Deck adds teak decking and reclining sun loungers around a pool or anywhere else. A complete 5 × 2 Pool beside a park's three-slide side automatically removes those three white end blocks and extends the flumes, water effects and rider paths into the water. Connections follow all four park orientations and saved layouts; removing the pool restores the standalone runouts.
- The park uses clear-coated fiberglass, shared PBR surface maps, brushed hardware, bolted flanges, rounded flume lips, open switchback stairs with tread strips and railings, illuminated wayfinding, and deck drainage. Shallow water has moving specular normals, irregular foam, caustic highlights, and translucent spray. All park geometry stays batched by material.
- Each outlet has a connected water jet, three breaking splash sheets, churning runout foam, and independently timed large droplets, fine spray and mist. Per-vertex effect data survives batching, so every outlet keeps its own motion after rotation, copying and save/reload.
- Detailed miniature people with shaped clothing, faces, varied hair and skin tones, passenger outfits, role-specific crew uniforms, and jointed walking animation. The whole crowd shares five instanced batches.
- Deep teal ocean driven by three independent 256² GPU FFT wave bands, with filtered displacement, sky and ship reflections, and depth-based refraction and absorption. Direct sun/moon glare is disabled. Sailing generates local hull waves, a persistent drifting foam and aeration field, and small bow/stern spray; the wake continues dissipating after engines stop. Repair basins remain drained.
- Red antifouling lower hull below the waterline, with rounded bilges, a closed keel and a raked bow stem. Drydock keel blocks and bilge stands meet the shaped underwater body.
- Modeled Pier 9 drydock: two extended repair basins, continuous port land, a central quay, and one outside sea gate per berth. The former inner gates and flooded lock chambers are removed, adding their length to the drained repair floors. Sailing restores the ocean; arrivals use the mooring pier.
- Ships center between the outside gate and far wall with equal bow/stern clearance. Hull supports and the camera follow the vessel; room layouts, build coordinates, and the authored hangar stay intact.
- Complete Pier 9 hangar: enclosed curved ends, corrugated barrel roof, skylights and clerestory windows, structural frames, three furnished workshop bays, roller and personnel doors, a five-tonne gantry crane, engine repair equipment, utilities, drainage, and a rear compressor apron. Static geometry is batched by material and rebuilt for hull refits.
- Raycast construction grid, drag-to-zone rooms, two-click walls, doors, hover/select, and demolition.
- Elongated, gradually tapered cruise-ship bow with a long foredeck, matching camera framing and berth clearance. Walls submenu with solid bulkheads, Glass Walls with inset windows, and low frameless Full Glass in clear or smoke-tinted finishes, both upright and slanted. Slanted runs have matching cropped glass end pieces and a clear interior behind them. Panel types survive save/reload, copying, rotation, and hull refits.
- The starter deck has upright tinted bow glass. Multi-deck ships leave the top deck free of factory glazing; added decks also start empty, with optional player-built walls or glass. Each new upper deck adds one playable row at the stern of every deck below it, forming stepped rear balconies. Existing rooms, walls, doors, stairs, and deleted glazing move together and survive saves and fleet switching. The original stepped, slanted front, cell scale, and compact deck spacing remain. Glass replaces adjacent railings, including the side returns of slanted windows.
- A boarding ramp connects the gangway to the drydock quay or harbor pier. The ship's rails meet its handrails at an exact one-cell opening.
- Every visible level renders its actual floors, rooms, walls, doors, glass, crew, and passengers at the same scale. Adding decks preserves the current camera zoom; press `V` to refit the whole ship to the view.
- Room furniture is 15% smaller, with taller models fitted uniformly below the deck above. Room footprints and construction squares keep their original size.
- Cabins have layered linen bedding, upholstered headboards, wood joinery, warm bedside lamps, stone surfaces, luggage, and woven rugs. Double cabins add a vanity; larger suites add lounge seating and coastal artwork. Crew quarters have naval bunks, a ladder, and vented lockers. Shared procedural PBR surfaces and batched furniture keep the interiors self-contained, including rotated construction previews and existing saves.
- The Ocean Resort Liner and Mega-Cruise Leviathan have forward bridges with full-width glazed wings and rooftop instruments: a rotating open-array radar above a railed service platform and braced mast, radome, antennas, spinning wind cups, and a turning weather vane. Smaller boats retain their stern bridges. Bridges sit one level above the top deck and follow its offset, hull widening, and deck additions; lower-deck cutaways omit them, with no support tower passing through lower decks.
- The Leviathan has a 30×12 top-deck build footprint, expandable to 33×13: its core deck length is 50% larger. Lower decks also include their stern balcony rows. Existing Leviathans gain the extra build columns while retaining rooms, crew, stairs, doors, and player-built walls.
- Responsive WebGL viewport: right-drag to pan, Alt + left-drag or middle-drag to orbit, scroll to zoom, and `V` to reset the view.
- In drydock, select a room and press `R` to turn its furnishings clockwise by 90 degrees. `R` also rotates the room/furniture preview: rotate a dragged room footprint before releasing, or rotate copied rooms (including walls and doors) before pasting with `Ctrl+V`. Furnishing orientation is saved with the layout.
- Keyboard shortcuts: `Q`/`E` or Page Down/Up for decks, `Space` to pause, `1`/`2` for speed, `O` for overlays, and `Esc` to cancel/select.
- Hallway zones, drag-to-extend rooms, box-copy blueprints, branching upgrades, and the management HUD.
- Decoupled pure-TypeScript game simulation (`src/sim/`):
  - **Build-the-boat-up progression:** start on a `10×6`, 1-deck *Coastal Bucket* and pay for Drydock hull stretches & upper decks
  - **Discrete voyage loops + Cruise Length upgrades + Endgame Perpetual Casino Cruise (`∞`)** with live **Return to Dock** button
  - **Two-gear staff management:** early **Smart Manager** auto-dispatch OR manual room assignment (e.g. *Carl → Room 2B*) for `+30%` Hands-On perk + VIP tips
  - **Flags of Convenience, False Flags, Maritime Heat & International Waters** (Velcro Multi-Flag hot-swapping!)
  - **32 tag-gated & chain-linked chaotic cruise events** (Poop Cruise / Norovirus chain, Jet-Ski Pirates, Pier Runners, PUA Bootcamp, Reddit Dock Crash, Perpetual Casino events, etc.)

## Run locally

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

## Build

```bash
npm install
npm run build
```

## Stack

- Next.js 15 (App Router) + React 19
- Three.js (client-only dynamic mount, WebGL2)
- TypeScript (strict) with `@/*` → `src/*`

The production build is a static export in `out/`, ready for a static host or the OpenGame CLI. Models and textures are generated locally; the viewport has no remote asset dependency. Existing `mega_cruise_save_v2` saves keep the same simulation, walls, and doors format.

## Verification

```powershell
npm run typecheck
npx playwright install chromium
npm test
npm run build
```

The browser suite covers construction, walls and doors, cancellation, save/reload, crew and voyages, hull upgrades and stacked decks, overlays and camera controls, all five competition viewport sizes, the largest vessel, every room model, and fresh-game reset. Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to use an existing Chromium installation, or `PLAYWRIGHT_BASE_URL` to test a served production export.

## Rendering architecture

- `src/core/Game.ts`: renderer, lighting, resize handling, animation loop, and disposal.
- `src/scenes/ShipDeckScene.ts`: simulation and HUD integration, building tools, and persistence.
- `src/systems/ShipRenderer.ts`: curved hull, deck cutaways, bulkheads, room surfaces, overlays, and previews.
- `src/systems/DrydockRenderer.ts` and `DrydockMaterials.ts`: batched Pier 9 scenery, procedural surfaces, signage, and warm light spill.
- `src/systems/DrydockLayout.ts`: shared basin, land, and lock clearances for each ship footprint.
- `src/systems/Pier9Hangar.ts`: complete procedural hangar structure, interior equipment, and service elevations.
- `src/systems/EnvironmentLighting.ts`: drydock evening light and sailing daylight.
- `src/systems/RoomModels.ts`: room furnishings; `WaterslideModels.ts` builds fixed water parks. `WaterslideLayout.ts` shares mesh, stair, slide, entrance and crew coordinates with `WaterslideRides.ts` and the passenger renderer.
- `src/systems/CabinModels.ts` and `CabinMaterials.ts`: cabin interiors, supplemental furnishings, and shared color, bump, and roughness maps.
- `src/systems/ShipAgents.ts`: wall-aware walking passengers and assigned crew, rendered with instancing.
- `src/systems/PeopleRenderer.ts`: shared character geometry, stable appearance variation, uniforms, and articulated poses.
- `src/systems/OceanRenderer.ts`: water integration, harbor pier, boarding gangway, and context recovery.
- `src/systems/OceanSimulation.ts` and `OceanSurface.ts`: GPU FFT wave bands, filtered geometry, and water shading. FFT attribution is in `THIRD_PARTY_NOTICES.md`.
- `src/systems/OceanWake.ts` and `OceanSpray.ts`: fixed-step hull waves, transported foam/aeration history, and droplets.
- `src/systems/OceanOptics.ts`: HDR sky, planar scene reflections, and scene color/depth captures. `OceanGpuTimer.ts` records asynchronous per-pass GPU timings in the water mesh's `userData.ocean` diagnostics.
- `src/systems/ThreeAssets.ts` and `DeckMaterials.ts`: shared GPU resources, static geometry batching, and procedural textures.
