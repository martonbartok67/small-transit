# Build checklist: Small Transit

Every item gets a status, with one line saying why.
- **Apply** means it is done in this build, and the line says what was done and how it was checked.
- **Skip** means it does not fit this product.
- **Deferred** means it fits, but waits on something named here.

Small Transit is a free browser game (a PWA). It has no business entity behind it, no accounts, no payments, and no data leaves the device.

Last pass: 17 Dec 2026. Checked by:
- `npm test` (47 tests).
- `npm run build`.
- Headless Chromium screenshots at 360×740, 390×844 and 768×1024 of: the title, new company (error, loading and success states), the game, and settings.

## 1. UX

| Item | Status | Reason |
| --- | --- | --- |
| One primary CTA per screen, above the fold | Apply | The title has one orange CTA (Continue when a save exists, otherwise New company). Setup has Found company, settings has Done, the bankruptcy report has Try again. Secondary actions are glass buttons or icons. |
| Sticky CTA on mobile | Apply | On the setup and settings panels the CTA sits in a sticky footer, so it stays visible while the panel scrolls on short phones. |
| Hick: at most 3 choices per decision | Apply | Region has 2 choices, difficulty 3, graphics 3 (cut from 4: Balanced was dropped, and old saves move to Auto). Settings and How to play left the title stack and became corner icons. |
| Hick: in-game Menu hub (8 tiles) and toolbar | Apply | The toolbar has five buttons: Explore, New line, Tools, Lines, Menu. The precise tools (Station, Road stop, Demolish) moved behind Tools. The Menu hub stays at 8 tiles: it is navigation players return to often, so findability beats a cap. |
| First session: always say what to do next | Apply | A five-step guided opening in the goal pill, with a coach mark (pulsing ring and bubble) on the exact button or town to tap. After it, the pill shows the most useful next action and acts on tap. Advanced systems unlock one at a time with a short intro card. Checked by a scripted phone run from the title to step 5. |
| Building on a phone: few taps, big targets, undo | Apply | New line builds a whole line in two taps (stops, route, first vehicle, one Build button with the cost broken down). Towns are tappable anywhere in town or on their label. Tapping the same town twice plans a bus loop. Cancel sits on every builder card, and Undo stays in the toast for 8 seconds after building, with a full refund. The drag-to-connect tools stay behind Tools for precise work. |
| Celebrate progress | Apply | Each step ends with a celebration card (burst, amount earned, step count), a chime and a vibration. Each career goal does the same with its cash bonus and any new rank; cards queue so two never overlap. Deliveries play a soft coin sound. |
| Keep a reason to come back | Apply | After the opening, 23 more career goals with cash bonuses. Mid-game goals (serve four towns, a line making $50k a month, $100k and $250k profit months, 20 and 30 vehicles, 25,000 passengers, worth $5M) fill the old gaps at months 17 to 40 and 47 to 67: a scripted company on both maps and three seeds now reaches a goal at least every 7 to 15 months through year six, and a test checks no gap over 12 months in years one to six on the classic map. From the second year, each January sets a challenge (passengers, profit or cargo, about 20% above last year) with a bonus of 8% of last year's income ($50k to $300k), so a large company still has something to reach for; the scripted company meets about a third of them. A month report card and a year review give a regular moment to look at results; the review names the new challenge. |
| Von Restorff: highlight the recommended choice | Apply | Greater Valley carries a "Recommended" tag. Standard difficulty and Auto graphics say "Recommended". The selected choice is shown in accent colour. |
| Fitts: big targets near the thumb | Apply | Top bar buttons went from 36 to 44px. CTAs are 58 to 62px tall at the bottom of the screen. The toolbar sits at the thumb. Help page dots are hidden under 420px wide, because Back and Next do the same job with bigger targets. |
| Respond under 400ms | Apply | Taps show a scale press within 120ms. Starting a company shows its loading state on the next frame, before the valley is generated. |
| Forms: loading, error and success states | Apply | New company is the only form. Error: an empty or 1-letter name shows inline red text, a red border and a shake, and focus moves to the field. Loading: "Founding your company…" on a dimmed, disabled button. Success: "<name> is open for business" toast as the game opens. |
| Labels stay visible | Apply | "Company name" is a real label above the field, never a placeholder. |
| Forms work by keyboard | Apply | Enter in the name field submits. Escape backs out of setup and settings. Every control is a native `<button>` or `<input>`, so it is reachable by Tab. |

## 2. UI and visual

| Item | Status | Reason |
| --- | --- | --- |
| 1 to 2 typefaces, not the default Inter look | Apply | Two: the platform UI face (SF on iOS, Roboto on Android) for UI, and the rounded system face (`ui-rounded`) for the wordmark. No Inter. |
| Every size from a type scale | Apply | Every font size in `style.css` was mapped onto 11 / 12 / 13 / 14 / 16 / 18 / 20 / 24 / 32px. The only exception is the logo, which uses `clamp()` because it is artwork. |
| Headline line-height 1.1 to 1.25 | Apply | `h1, h2 { line-height: 1.2 }`. The stacked wordmark uses 0.88 on purpose: it is a logo lock-up, not a headline. |
| Spacing on a 4/8px grid | Apply | Every padding, margin and gap was rounded to a multiple of 4px. |
| Group with space instead of boxes | Apply | Setup and settings group by space and small caps labels. The only boxes are those that are themselves controls (map cards, segment bars, the settings list). |
| Tinted greys plus one accent | Apply | Greys are blue-green tinted (`#1e252a`, `#a3ada3`). The accent is orange `#f2a43a`, and the settings switches moved from green to the accent. Red `--bad` stays as an error and status colour, not a second accent. Line colours on the map are data and stay. |
| Contrast AA (4.5:1) | Apply | Measured on the real colours (panel alpha blended over the map). Results below. Two items were fixed: the map card stat line (dropped 75% opacity) and the CTA subline (72% to 80% opacity). |
| Concentric radius | Apply | Menu panels are 32px with 16px padding, so everything inside is 16px. Segments inside segment bars are 12px (16 minus 4 padding). Map art inside cards is 8px (16 minus 8). |
| Alpha borders, soft layered shadows | Apply | Borders are `rgba(255,255,255,.1–.16)`. `--shadow` is three layers (1/4/12px). The orange CTA glow was replaced by that neutral shadow. |
| Hero: one strong shape, real product, title, one line, 1 to 2 CTAs | Apply | The wordmark is the shape and the live 3D game is the image. Title plus one line: "Build a railway empire from one station." CTAs: Continue and New company only. |
| No AI-slop tells | Apply | Removed: the light sweep on the CTA, the orange glow shadow, the glow ring on the selected map card, and the "✓" text glyph (now a drawn tick). There are no emoji, italics, reviews or external links. |
| Frosted glass panels | Apply | At 78% opacity (muted text stays above 4.5:1 over bright meadow), the top bar, goal pill, toolbar, popovers, toasts, sheets and builder cards are translucent with an 18 to 22px backdrop blur and a 1px top highlight. Saver graphics (or Auto after it steps down) switches them to solid panels, so slow phones pay nothing. Sheets and builder cards use a denser glass (86%) so their rows stay readable. |
| Premium 3D look | Apply | Sky dome with a horizon haze matching the fog, a lower sun for longer shadows, golden hour light, a shorter and brighter blue night, a lower camera at close zoom, noise-based meadow colours, headlamps after dark, waiting figures at stops and a tilt-shift blur on High. Checked with before and after phone screenshots by day, golden hour and night. |
| Performance on slow phones | Apply | Measured with Playwright at 390×844 under 4× CPU throttling. Auto quality now steps down after 2 seconds below about 30 fps (it used to need 120 running frames and ignored frames over 100 ms, so it never stepped down). Shadow maps are 2048 on High and 1024 on Medium (4096 cost about 15% more GPU time for no visible gain). The terrain grid builds in 13 ms instead of about 300 ms, and the 2048 px ground texture is painted a few ms per frame after a small preview, so the title has no second-long stall. Frames are capped at 60, and a paused, still view skips the 3D render. |
| Sound levels and volume | Apply | Every sound was rendered offline and measured (peak and A-weighted loudness). The breeze bed was as loud as the fanfare; it now sits about 15 dB under the cues, the horn and game-over sound were raised, and a limiter guards against clipping. Settings has a volume slider. |
| Company worth counts what you built | Apply | Worth was cash minus loan plus vehicle resale, so the first year always showed a 17 to 27% loss. Track, roads and stops now count at 60% of their build cost, so a sensible first year ends between -5% and +4% (scripted company, both maps, three seeds). Saves move to version 8; goals new in this version that an old company already meets are marked done quietly. |
| Read the busy places | Apply | Buildings between the camera and the selected line's stations (or the stations nearest the middle of the view) fade to a fine dither, so platforms, trains and waiting crowds stay visible in dense downtowns. Low houses stay solid. Lines are named after the towns they join ("Elmstead – Ashford", "Carlow loop"), and old "Rail 1" names are renamed on load. Waiting figures have heads, coats, hats, children and suitcases, and wheels turn on close vehicles. Checked with phone screenshots at a downtown station before and after. |
| Dark mode | Skip | The game UI is dark by design over a lit 3D map. A light theme would fight the night cycle. |

## 3. Motion

| Item | Status | Reason |
| --- | --- | --- |
| Transform and opacity only, ease-out, UI under 300ms | Apply | All UI animation now uses `--ease` (ease-out) at 120ms (press) or 240ms (enter). The logo drop went from 1s to 240ms, button stagger from 700ms to 240ms, and panels from 500ms to 240ms. Switch knobs animate transform only. |
| Exceptions | Skip | The scene fade between flyover shots (500ms) is a camera cut, not UI motion. The little train on the logo rail is a 7s decorative loop. Both stop under reduced motion. |
| Enter from scale(.97) | Apply | The `rise`, `drop`, `sheet-up` and `stamp-in` keyframes all start at `scale(0.97)` with opacity 0. |
| Buttons press to scale(.97) | Apply | A global `button:not(:disabled):active { transform: scale(.97) }`. This replaced the .975 and .98 values and covers in-game buttons that had none. |
| Shake on errors | Apply | Error toasts (cannot afford, cannot build, loan limit) get a red border and a 280ms shake. So does the invalid name field. |
| Stagger list items | Apply | Menu tiles and sheet lists enter 30ms apart, capped at 150ms. |
| prefers-reduced-motion | Apply | All CSS animations and transitions drop to 1ms. The title flyover stops orbiting and only cuts between shots. |
| Drag or overscroll physics, 3D tilt | Apply (pan) | A flick on the map keeps it gliding and slowing for about a second; any touch stops it, and reduced motion turns it off. Page overscroll stays disabled (`overscroll-behavior: none`). Device tilt adds nothing to a map game. |
| Money feedback | Apply | The cash figure rolls to its new value and glows green for 0.9s when money comes in. Reduced motion shows the new figure at once. |

## 4. Launch and SEO

| Item | Status | Reason |
| --- | --- | --- |
| Meta title and description of 160 characters or less | Apply | Title: "Small Transit: railway and road tycoon". The description is 139 characters. The 404 page has its own. |
| OG image 1200×630 | Apply | `public/small-transit-railway-tycoon-og.jpg`: a render of the title screen, 1200×630, 146 KB, with `og:image:alt`, plus `og:*` and `twitter:card` tags. |
| Absolute `og:image` and `og:url` | Deferred | Some scrapers need absolute URLs. This waits on the production domain. |
| Favicon | Apply | Already there: SVG, 32px PNG, apple-touch icon and manifest icons. The maskable icon (`icon-maskable.svg` and its 512px PNG) shrinks the train and bus to 72% so they sit inside the 80% safe circle Android crops to. |
| Real reviews linked to Google Business Profile | Skip | There is no business and no profile. Showing reviews would also need a statement on how they are verified (EU Omnibus rules). |
| Search Console, sitemap, robots.txt | Deferred | All three need the production domain. With one page, the sitemap is a single URL. |
| Analytics | Skip | Deliberately none. No tracking means no consent banner and no data leaving the device. |
| Custom 404 | Apply | `public/404.html`: styled, `noindex`, one CTA back to the game. Most static hosts (Netlify, Cloudflare Pages, GitHub Pages) serve it automatically. |
| Custom domain on HTTPS | Deferred | Waits on hosting. The service worker already requires HTTPS. |
| Tests at mobile breakpoints | Apply | Checked at 360, 390 and 768px wide. At 360px this found the corner icons overlapping the kicker (fixed with more top padding) and the help Next button cut off (fixed by hiding the dots). |
| Compress images, keyword file names, alt text | Apply | The OG image is compressed JPEG with a keyword name and has alt text. The page has no `<img>` elements: map previews and icons are inline SVG marked `aria-hidden`, and buttons carry `aria-label`. |

## 5. Legal (NL)

| Item | Status | Reason |
| --- | --- | --- |
| KvK number and address | Skip | Not a business, and nothing is sold. This becomes required if the game is ever monetised or published by a company. |
| Privacy policy | Skip | No personal data is processed by anyone: saves, settings and the company name stay in the browser's localStorage. A one-paragraph notice saying so would still be good practice at launch (deferred to hosting). |
| Cookie consent | Skip | No cookies and no tracking. localStorage is used only for things the player explicitly does (saves and settings), which is strictly necessary. |
| Consent on forms, collect only what you need | Apply | The only form asks for a company name, which never leaves the device. |
| Image rights | Apply | Every visual is generated in code (procedural textures, geometry, SVG) or rendered from the game. There are no stock or third-party images or fonts. |
| No claims you can't back up | Apply | The copy describes only features that exist ("10 towns", "8.8 × 6.0 km" are computed from the map data). |
| European Accessibility Act | Skip | Not an e-commerce or booking service. Keyboard and contrast work above covers the basics anyway. |

## Only when the build needs it

| Item | Status | Reason |
| --- | --- | --- |
| Reservation or payment flow (Stripe, SPF/DKIM, RLS, Sentry) | Skip | There are no payments, emails, database or server. |
| Error monitoring | Deferred | Worth adding with hosting to see WebGL failures on real phones. It needs a privacy notice first. |

## Contrast results

Measured with panel alpha blended over the map green.

| Pair | Ratio |
| --- | --- |
| Ink on HUD panel | 12.9:1 |
| Muted text on HUD panel | 6.4:1 |
| Muted text on menu panel | 6.9:1 |
| Muted text on map card | 6.1:1 |
| Accent text on menu panel | 7.7:1 |
| Error red on menu panel | 6.2:1 |
| CTA label on orange | 7.8:1 |
| CTA subline (80%) on orange | 5.3:1 |
| Selected tool label on accent | 8.4:1 |

Not covered: the tagline and labels drawn over the 3D scene, whose background changes as the camera moves. They rely on a dark gradient and text shadows instead of a fixed ratio.
