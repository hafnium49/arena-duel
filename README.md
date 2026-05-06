# Arena Duel — 3D FPS

A browser-based 3D first-person shooter where you face a single AI opponent in a closed arena.
Built with [Three.js](https://threejs.org/) — no build step, no install, just open in a browser.

## Controls

| Key | Action |
|-----|--------|
| `↑` / `↓` | Move forward / backward |
| `←` / `→` | Turn left / right |
| `Space` | Shoot (hold for auto-fire) |
| `R` | Reload |

## Gameplay

- The arena is a 50 × 50 closed space with cover blocks scattered around.
- You spawn in one corner; the **armored red mech** spawns in the opposite corner.
- A red beacon hovers above the enemy so you can spot them through the fog.
- The AI hunts you with line-of-sight detection, **fires in 2-3 round bursts**, **leads its aim** (predicts where you'll be), strafes around cover, and repositions when it loses sight of you.
- You have **100 HP** and a **12-round magazine**; the enemy has **150 HP**. The duel is *not* meant to be easy.
- First to reach 0 HP loses. End-of-match stats show time, shots, hits, and accuracy.

## HUD

- **Crosshair** at center.
- **Match timer** at top center.
- **Tactical radar** at top right — player at center facing up, enemy as a red blip when you have line of sight (yellow when tracking-only), cover blocks shown as gray rectangles, range rings.
- **Notifications** (e.g. "CONTACT — ENEMY SPOTTED") fade in below the timer.
- **Health bar** (bottom-left) and **enemy health bar** (bottom-right).
- **Ammo counter** with **reload progress bar** that fills during reload.
- **Damage direction indicator** — a red arrow flashes around the crosshair pointing toward whoever just shot you.
- **Damage vignette** flashes the screen red when you're hit.
- **Hit marker** (small red X at the crosshair) when you land a shot.

## Run it

Because the page uses ES modules (Three.js via importmap), you need to serve the files over HTTP — opening `index.html` directly with `file://` won't work in most browsers.

Pick any of the following from the project directory:

```bash
# Python 3
python3 -m http.server 8000

# Node
npx --yes serve -l 8000

# PHP
php -S localhost:8000
```

Then open <http://localhost:8000> in your browser and click **ENTER THE ARENA**.

## Files

- `index.html` — page shell, HUD, start/end overlays
- `styles.css` — HUD and overlay styling
- `game.js` — Three.js scene, player, AI, shooting, collision, game loop

## Tweakable knobs

The top of `game.js` exposes most balance values:

```js
const ENEMY_MAX_HEALTH = 150;
const ENEMY_MOVE_SPEED = 4.4;
const ENEMY_DAMAGE = 14;
const ENEMY_FIRE_COOLDOWN_BURST = 0.12;   // between shots within a burst
const ENEMY_FIRE_COOLDOWN_PAUSE = 0.65;   // between bursts
const ENEMY_BURST_MIN = 2;
const ENEMY_BURST_MAX = 3;
const ENEMY_AIM_INACCURACY = 0.045;
const ENEMY_LEAD_TIME = 0.18;             // seconds — predicts player movement
```

Lower the damage, lengthen the cooldowns, raise the inaccuracy, or drop the lead time to make the AI easier.
