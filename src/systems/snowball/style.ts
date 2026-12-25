/**
 * @file style.ts
 * @brief Snowball mode CSS, injected once when the mode's chunk first loads.
 */

const CSS = `
.snowball-hud { position: fixed; top: 10px; left: 50%; transform: translateX(-50%); z-index: 160;
  display: flex; flex-direction: column; align-items: center; gap: 6px; pointer-events: none;
  font: 600 13px/1.3 system-ui, sans-serif; color: #fff; text-shadow: 0 1px 3px rgba(20, 30, 70, 0.6); }
.snowball-hud .sb-top { display: flex; gap: 8px; align-items: center; padding: 6px 12px; border-radius: 999px;
  background: rgba(120, 150, 230, 0.45); backdrop-filter: blur(6px); }
.snowball-hud .sb-room { letter-spacing: 0.12em; }
.snowball-hud .sb-timer { font-variant-numeric: tabular-nums; font-size: 16px; min-width: 3.2em; text-align: center; }
.snowball-hud .sb-board { list-style: none; margin: 0; padding: 6px 10px; border-radius: 12px; min-width: 180px;
  background: rgba(40, 50, 110, 0.35); backdrop-filter: blur(6px); }
.snowball-hud .sb-board li { display: flex; gap: 8px; justify-content: space-between; font-weight: 500; }
.snowball-hud .sb-board li.sb-me { font-weight: 800; }
.snowball-hud .sb-board .sb-dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; margin-right: 6px;
  background: var(--sb-color, #fff); box-shadow: 0 0 4px var(--sb-color, #fff); }
.snowball-hud .sb-banner { padding: 4px 12px; border-radius: 10px; background: rgba(255, 105, 180, 0.55); }
.snowball-hud .sb-banner[data-kind="warn"] { background: rgba(255, 140, 60, 0.7); }
.snowball-hud .sb-hint { font-weight: 500; font-size: 11px; opacity: 0.85; }
.snowball-charge { position: fixed; left: 50%; top: calc(50% + 22px); width: 64px; height: 6px; margin-left: -32px;
  border-radius: 3px; background: rgba(255, 255, 255, 0.25); z-index: 160; pointer-events: none; overflow: hidden; }
.snowball-charge > span { display: block; height: 100%; width: 0; border-radius: 3px;
  background: linear-gradient(90deg, #bfe3ff, #ffffff, #ffd1f0); }
.snowball-charge.sb-full { box-shadow: 0 0 0 2px #fff, 0 0 12px 3px rgba(255, 150, 215, 0.9); }
.snowball-charge.sb-full > span { background: linear-gradient(90deg, #ff9ed8, #ffd1f0, #ff9ed8); }
.snowball-hud .sb-hint-touch { display: none; }
body.touch-input .snowball-hud .sb-hint-mouse { display: none; }
body.touch-input .snowball-hud .sb-hint-touch { display: inline; }
.snowball-throw-btn { display: none; position: fixed; z-index: 901; width: 84px; height: 84px; border-radius: 50%;
  bottom: max(28px, env(safe-area-inset-bottom)); right: max(24px, env(safe-area-inset-right));
  border: 3px solid rgba(255, 255, 255, 0.85); background: rgba(150, 190, 255, 0.55); color: #fff; font-size: 38px;
  box-shadow: 0 4px 16px rgba(40, 60, 140, 0.35); touch-action: none; user-select: none; -webkit-user-select: none; }
.snowball-throw-btn[data-side="left"] { right: auto; left: max(24px, env(safe-area-inset-left)); }
.snowball-throw-btn.is-down { background: rgba(255, 105, 180, 0.7); transform: scale(0.94); }
body.touch-input .snowball-throw-btn { display: block; }
body.touch-input .snowball-throw-btn.is-blocked { display: none; }
.snowball-frost { position: fixed; inset: 0; z-index: 155; pointer-events: none; opacity: 0;
  transition: opacity 0.9s ease-out;
  background:
    radial-gradient(circle at 0% 0%, rgba(255,255,255,0.95) 14vmin, rgba(255,255,255,0) 30vmin),
    radial-gradient(circle at 20% -6%, rgba(255,226,243,0.85) 10vmin, rgba(255,226,243,0) 22vmin),
    radial-gradient(circle at 50% -10%, rgba(226,242,255,0.7) 10vmin, rgba(226,242,255,0) 22vmin),
    radial-gradient(circle at 80% -6%, rgba(255,255,255,0.85) 10vmin, rgba(255,255,255,0) 22vmin),
    radial-gradient(circle at 100% 0%, rgba(255,226,243,0.95) 14vmin, rgba(255,226,243,0) 30vmin),
    radial-gradient(circle at -5% 34%, rgba(226,242,255,0.85) 9vmin, rgba(226,242,255,0) 20vmin),
    radial-gradient(circle at -5% 68%, rgba(255,255,255,0.8) 9vmin, rgba(255,255,255,0) 20vmin),
    radial-gradient(circle at 105% 32%, rgba(255,255,255,0.8) 9vmin, rgba(255,255,255,0) 20vmin),
    radial-gradient(circle at 105% 66%, rgba(226,242,255,0.85) 9vmin, rgba(226,242,255,0) 20vmin),
    radial-gradient(circle at 0% 100%, rgba(255,226,243,0.95) 14vmin, rgba(255,226,243,0) 30vmin),
    radial-gradient(circle at 22% 106%, rgba(255,255,255,0.85) 10vmin, rgba(255,255,255,0) 22vmin),
    radial-gradient(circle at 50% 110%, rgba(226,242,255,0.7) 10vmin, rgba(226,242,255,0) 22vmin),
    radial-gradient(circle at 78% 106%, rgba(255,226,243,0.85) 10vmin, rgba(255,226,243,0) 22vmin),
    radial-gradient(circle at 100% 100%, rgba(255,255,255,0.95) 14vmin, rgba(255,255,255,0) 30vmin); }
.snowball-frost.sb-on { opacity: 0.95; transition: opacity 0.06s; }
body.a11y-motion-reduced .snowball-frost.sb-on { opacity: 0.45; }
.snowball-toast { position: fixed; left: 50%; top: 32%; transform: translate(-50%, -50%) scale(0.9); z-index: 161;
  pointer-events: none; opacity: 0; transition: opacity 0.25s, transform 0.25s;
  font: 800 28px/1.2 system-ui, sans-serif; color: #fff; text-shadow: 0 2px 8px rgba(255, 80, 170, 0.7); }
.snowball-toast.sb-on { opacity: 1; transform: translate(-50%, -50%) scale(1); }
.snowball-tags { position: fixed; inset: 0; pointer-events: none; z-index: 150; overflow: hidden; }
.snowball-tag { position: absolute; left: 0; top: 0; white-space: nowrap; font: 600 12px/1.2 system-ui, sans-serif;
  color: #fff; padding: 2px 7px; border-radius: 9px; text-shadow: 0 1px 2px rgba(0,0,0,0.45);
  background: color-mix(in srgb, var(--tag-color, #ff69b4) 70%, transparent); }

#snowball-entry { margin: 10px auto 0; text-align: center; }
#snowball-entry .sb-panel { position: fixed; top: 8vh; left: 50%; transform: translateX(-50%); z-index: 400;
  width: min(420px, 94vw); box-sizing: border-box; padding: 16px 18px; border-radius: 16px; text-align: left;
  background: linear-gradient(160deg, #eef6ff, #ffe4f2); color: #2b2350; box-shadow: 0 12px 40px rgba(30, 30, 90, 0.28); }
#snowball-entry .sb-panel h2 { margin: 0 0 4px; font-size: 1.05rem; }
#snowball-entry .sb-panel p { margin: 4px 0 10px; font-size: 0.8rem; opacity: 0.85; }
#snowball-entry .sb-row { display: flex; gap: 8px; align-items: center; margin: 8px 0; flex-wrap: wrap; }
#snowball-entry label { font-size: 0.78rem; font-weight: 600; min-width: 4.5em; }
#snowball-entry input, #snowball-entry select { font: inherit; font-size: 0.9rem; padding: 5px 8px; border-radius: 8px;
  border: 1px solid #c9b8ef; background: #fff; color: #2b2350; }
#snowball-entry input[name="room"] { text-transform: uppercase; letter-spacing: 0.15em; width: 8em; }
#snowball-entry .sb-status { min-height: 1.2em; font-size: 0.8rem; margin: 6px 0 0; }
#snowball-entry button:focus-visible, #snowball-entry input:focus-visible, #snowball-entry select:focus-visible {
  outline: 3px solid #ff69b4; outline-offset: 2px; }
#snowball-entry .sb-colors { gap: 4px; }
#snowball-entry .sb-colors input[type="radio"] { appearance: none; -webkit-appearance: none; width: 20px; height: 20px;
  padding: 0; margin: 0; border-radius: 50%; border: 2px solid #fff; background: var(--sb-color);
  box-shadow: 0 0 0 1px #c9b8ef; cursor: pointer; }
#snowball-entry .sb-colors input[type="radio"]:checked { box-shadow: 0 0 0 3px #2b2350; transform: scale(1.12); }
#snowball-entry .sb-roster h3 { margin: 10px 0 4px; font-size: 0.8rem; }
#snowball-entry .sb-roster .sb-board { list-style: none; margin: 0; padding: 6px 10px; border-radius: 10px;
  background: rgba(255, 255, 255, 0.65); font-size: 0.85rem; max-height: 30vh; overflow-y: auto; }
#snowball-entry .sb-roster .sb-board li { display: flex; gap: 8px; justify-content: space-between; padding: 1px 0; }
#snowball-entry .sb-roster .sb-board li.sb-me { font-weight: 800; }
#snowball-entry .sb-roster .sb-dot { display: inline-block; width: 10px; height: 10px; border-radius: 50%;
  margin-right: 6px; background: var(--sb-color, #fff); box-shadow: 0 0 0 1px rgba(43, 35, 80, 0.35); }
@media (prefers-reduced-motion: reduce) {
  .snowball-frost, .snowball-toast { transition: none; }
  .snowball-frost.sb-on { opacity: 0.45; }
}
`;

let _installed = false;

export function installSnowballStyles(): void {
    if (_installed || typeof document === 'undefined') return;
    _installed = true;
    const style = document.createElement('style');
    style.id = 'snowball-style';
    style.textContent = CSS;
    document.head.appendChild(style);
}
