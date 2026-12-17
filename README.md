# Small Transit

A 2D transport tycoon for phones, in the spirit of Transport Fever. Carry passengers between six towns and freight from farms, forests and an oil well by rail and road, modernise your fleet through the decades, grow the towns you serve, and stay solvent.

## Run

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # headless simulation tests, including bot-played games
npm run build    # static build in dist/
```

## How to play

- **Title screen:** a flyover of a running valley. **New company** picks a name, a region (Greater Valley: 10 towns; Classic Valley: 6 towns) and a difficulty (Relaxed $3M, Standard $1.5M, Tycoon $800k starting capital). **Settings** (also in the in-game Menu) toggle sound (with a volume slider), vibration and town traffic and set graphics to Auto, High or Saver.

- **The opening:** a new company starts with a five-step guide in the goal pill under the cash: link two towns, earn the first fare (the game fast-forwards until it arrives, usually within 20 seconds), add a second vehicle ($100k bonus), take a contract (an easy starter on a town you serve) and link a third town ($150k bonus). A pulsing coach mark points at the exact button or town to tap, and each step ends with a celebration. Afterwards the pill always shows the most useful next thing: an empty or busy line, the most urgent contract, an unserved town worth linking, freight, or the next career goal. Tap it to act.
- **Systems unlock one at a time,** each with a short intro card: contracts (with the third step, or month 4), stop ratings (month 9), breakdowns (month 18) and booms and recessions (month 30). Companies saved before this have everything on.
- **New line (two taps):** tap New line, then two places (towns, industries or stops). The game picks good stops (reusing ones already there), routes the track or road, and adds the first vehicle; the card shows each cost and one Build button. Switch between train and bus (or freight train and truck) on the card. Starting from the end stop of a line offers to extend that line instead. A new stop that joins its first line opens with half a month of passengers already waiting.
- **Tap the same town twice** for a bus loop around it: three or four stops on its streets and a bus, usually about $80k.
- **Undo:** for 8 seconds after building, the toast offers Undo, which takes the whole purchase back with a full refund.
- **From anywhere:** town, industry and stop sheets have a New line from here button (Ship its grain on a farm, which also frames the factory that takes it). The plan card shows how many people the line reaches.
- **Tools** holds the precise tools (Station, Road stop, Demolish).
- **Station / Road stop tools:** tap the map to build. While you hold, the stop's catchment lights up the houses it would reach (bright for people with no stop yet) and its tag counts them and names any industries in reach. A stop inside the dashed ring around an industry ships and receives its cargo.
- Every delivery floats its earnings ("+$8k") up from the stop; a finished contract floats its reward from its town or industry.
- **Explore:** drag from a stop to another stop of the same kind to build a line. Track and roads follow the land: rivers need bridges, hills cost more, and new track through a town clears the houses in its way. Country roads and town streets already exist, so road lines along them are almost free.
- Drag a line's end bar to extend it, or back to its first stop to make a loop. Drag the middle of a line over a stop to add it, or over its own stop to remove it.
- Lines are named after the towns they join, for example "Elmstead – Ashford" or "Carlow loop".
- Tap a line to buy or sell vehicles: trains and buses carry passengers, freight trains and trucks carry cargo. Tap a stop, an industry, a town or a vehicle for details; Follow keeps the camera on a vehicle.
- **Vehicle models** unlock by year (13 models, 1950 to 1990): newer ones are faster and bigger but dearer. Vehicles cost more to run as they age; **Renew** on a line replaces old or outdated ones with the newest model. **Full load** makes vehicles wait at the first stop until full.
- **Stop ratings:** every served stop has a rating (shown on its label and sheet) that eases toward a target set by how recently a vehicle called (45%), how much room is left (25%), and the age (15%) and top speed (15%) of the last vehicle. Passengers turning up scale by 0.4 + 0.8 × rating, and a stop gets that share of an industry's output (all of it from 75%). The stop sheet shows each factor, weakest first.
- **Breakdowns:** vehicles break down about 0.25 times a year when new, plus 0.3 a year for every year of age, and stand still for a few seconds (a warning sign marks them). Renewing resets the count.
- **Business cycle:** after the first year, each month has a 3.5% chance of a boom (+25% travel and industry output) or a recession (−28%) lasting 6 to 14 months. News announces both; Finance shows the current state.
- **Freight:** farms grow grain for the food plant, forests send logs to the sawmill and the oil well feeds the refinery; the factories turn what arrives into food, goods and fuel for towns. Primary industries produce more when most of their output is shipped.
- **Towns** are laid out in street blocks with a downtown, grow with good passenger service and steady food, goods and fuel, and level off at about four times their starting size. Road stops in town sit on the streets, and bus routes follow them.
- **Contracts:** the target pill under the cash shows your most urgent contract, or the offers waiting. Up to three offers at a time (raw cargo to a factory, food, goods or fuel for a town, passengers to a town, or a new rail or bus link between two towns); a new one arrives each month and offers lapse after four months. Accept up to three: the reward is paid the moment you finish, and missing the deadline costs 10% of it. **Career goals** (25 of them: first line, towns served, passengers, cargo, lines, fleet size, a line's monthly profit, the company's monthly profit, company worth, contracts) each pay a cash bonus the moment you reach them ($40k early on, $150k to $200k later) and raise your rank from Newcomer to Transport empire (2, 6, 11, 16 and 21 goals). Early goals come every few minutes; the later ones about one or two a year.
- **Yearly challenge:** from the second year, each January sets a target for the year (passengers, profit or cargo, about 20% above the year before) with a bonus. It shows in the goal pill, the Contracts sheet and the year review.
- **Company worth** is cash minus the loan, plus what the fleet would sell for, plus track, roads and stops at 60% of what they cost.
- **Reports:** at each month-end a one-line card shows what was carried, the month's profit and the best line (tap it for Finance). On 1 January the game pauses for the **year in review**: income, profit, money invested, passengers, cargo, company worth and its change, the best line, and your next goal.
- **Menu:** Contracts, Finance (overview with charts, a statement by month and year, loans and ticket prices), Lines, Vehicles, Towns, Industries and News. The **layers** button switches the map between line colours, plain, coverage (which houses reach a stop), cargo flows and **demand** (amber arcs from each stop to where its waiting passengers want to go, as thick as the crowd, and dashed arcs between the unlinked towns with the most potential).
- Passengers and cargo walk or are carried across between stops less than 160 units apart, so a bus stop next to a station feeds the trains.
- **Finance:** borrow up to $3M at 5% a year. Three month-ends in a row with negative cash means bankruptcy.
- **Ticket prices** (in Finance) are set per mode from 50% to 200%. Dearer tickets earn more per rider but fewer people travel (demand × price^-1.5).
- The game saves every month-end and when you leave the app; the title screen offers **Continue**.
- Drag empty ground to move the map; pinch or scroll to zoom; twist two fingers (or Q and E) to turn the view. Space pauses; 1, 2 and 3 set the speed.
- Drag empty ground to move the map; a flick keeps it gliding for a moment (not under reduced motion).
- The map is a lit 3D landscape (Three.js): a gradient sky with a sun glow, long soft shadows, golden mornings and evenings, a short blue night with lit windows and train and bus headlamps, patchy meadow colours, smoke and steam, turning wheels up close, and little figures (some with hats, children or suitcases) waiting at busy stops. Tall buildings in front of the selected line's stations, or the stations in the middle of the view, fade to a see-through dither so platforms stay visible. On High graphics the top and bottom of the view drift out of focus like a model railway photo. Panels are frosted glass (solid on Saver). Quality steps down by itself within a few seconds on slow devices, the game draws at most 60 frames a second and stops drawing the 3D scene while paused and still; without WebGL the game falls back to the original 2D map.
- **Sound** (WebAudio, made in code): a soft breeze with birdsong by day and crickets at night (louder when zoomed in), a tick on buttons, a coin for fares, a two-tone horn now and then when a train pulls in on screen, and a fanfare for each goal. Levels were measured by rendering each sound offline: the ambient bed sits well under every cue, and a limiter stops stacked sounds from clipping.

## Architecture

```
src/sim/          deterministic simulation, no DOM
  world.ts        clock, building, passenger and cargo flows, payments, month close, saving
  router.ts       stop-to-stop routing for passengers and cargo (backward Dijkstra per destination)
  terrain.ts      grid A* for new track and road, following terrain, roads and streets
  vehicles.ts     vehicle movement and spacing
  towns.ts        compact towns on a lot grid (street frontage first, downtown), catchment, logistic growth
  economy.ts      cash, loan, monthly and yearly ledgers, history, ticket prices, bankruptcy
  planner.ts      two-tap line planning: picks stops, routes the way, prices the line and its first vehicle
  progress.ts     the guided opening steps and the systems that unlock over time
  config.ts       every balance number and the vehicle model catalogue
  maps/           the maps (greater.ts, valley.ts): rivers, hills, forests, country roads, towns, industries
src/render3d/     3D renderer: height field, procedural textures, instanced towns, trees and vehicles, screen-space overlay
src/render/       original Canvas 2D renderer (fallback) and the shared colour theme
src/ui/           camera, gesture editor, guide (goal pill and coach marks), menus (title, new company, settings, bankruptcy), settings storage, DOM HUD: sheets with a back stack that patch live numbers in place, so they scroll while the game runs
tests/            unit tests and two bots (sensible, reckless) used for tuning
```

Passengers and cargo move as fractional groups (count per destination) rather than one object each, which keeps the simulation and saves small on a phone.

Balance targets, checked by `npm test`: towns stay below four times their starting size and stops are not permanently full after 20 years; every one-train rail line between the four larger towns pays its way; a farm to food plant to town chain pays; the sensible bot grows the company to more than 1.3× its starting value in five years; and the reckless bot (borrows to the limit, builds the longest lines first) goes bankrupt.
