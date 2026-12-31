// src/debug/panel.ts
// Debug UI panel for toggling initialization stages

import { CONFIG } from '../core/config.ts';
import { getAverageGpuFrameTime } from '../core/gpu-frame-stats.ts';
import { GPU_OPTIONAL_FEATURES, getPlatformCapabilities } from '../core/platform/capabilities.ts';
import { frameScheduler } from '../core/scheduler/frame-scheduler.ts';
import { uAoStrength, uBloomRadius, uBloomThreshold } from '../foliage/post-processing-uniforms.ts';
import { setIrradianceEnabled } from '../rendering/irradiance-probes.ts';
import { switchRendererPreference, type RendererBackend } from '../rendering/renderer-mode.ts';
import {
    getShadowSoftnessState,
    setShadowPcssEnabled,
    setShadowSoftness,
} from '../rendering/shadow-softness.ts';
import { getFoliageLodStats, setFoliageLodDebugHighlight } from '../systems/batcher-lod.ts';
import { getFogTelemetry } from '../systems/environment/atmosphere-fog.ts';
import {
    collectSystemsBudget,
    getBudgetCapViolations,
} from '../systems/performance-budget/systems-budget.ts';
import { registerAllSystemTelemetry } from '../systems/performance-budget/systems-telemetry.ts';
import {
    DEBUG_CONFIG,
    DEBUG_STAGES,
    StageLoader,
    getAllStageStatuses,
    StageStatus,
    type DebugStages,
    type StageMetadata,
} from './stages.ts';

/**
 * Debug panel UI controller
 */
export class DebugPanel {
    private panel: HTMLElement | null = null;
    private stageElements: Map<keyof DebugStages, HTMLElement> = new Map();
    private updateInterval: number | null = null;
    private batcherStatsEl: HTMLElement | null = null;
    private fogStatsEl: HTMLElement | null = null;
    private governorEl: HTMLElement | null = null;
    private systemsBudgetEl: HTMLElement | null = null;
    private frameSystemsSummaryEl: HTMLElement | null = null;
    private frameSystemsListEl: HTMLElement | null = null;
    private frameSystemRows = new Map<string, { box: HTMLInputElement; text: HTMLElement }>();
    private frameSystemsKey = '';
    private lodStatsEl: HTMLElement | null = null;
    private lodHighlightEnabled = false;

    /**
     * Create and show the debug panel
     */
    createPanel(): void {
        if (this.panel) {
            console.warn('[DebugPanel] Panel already exists');
            return;
        }

        // Create panel container
        const panel = document.createElement('div');
        panel.id = 'debug-panel';
        panel.style.cssText = `
      position: fixed;
      top: 10px;
      right: 10px;
      background: rgba(0, 0, 0, 0.9);
      color: #0f0;
      padding: 12px;
      border: 2px solid #0f0;
      border-radius: 6px;
      font-family: 'Courier New', monospace;
      font-size: 11px;
      max-width: 280px;
      max-height: 80vh;
      overflow-y: auto;
      z-index: 999999;
      box-shadow: 0 4px 20px rgba(0, 255, 0, 0.3);
    `;

        // Header
        const header = document.createElement('div');
        header.style.cssText = `
      font-weight: bold;
      font-size: 13px;
      margin-bottom: 12px;
      padding-bottom: 8px;
      border-bottom: 1px solid #0f0;
      display: flex;
      justify-content: space-between;
      align-items: center;
    `;
        header.innerHTML = `
      <span>🐛 Debug Stages</span>
      <button id="debug-panel-close" style="
        background: transparent;
        border: 1px solid #f00;
        color: #f00;
        padding: 2px 6px;
        cursor: pointer;
        font-size: 10px;
        border-radius: 3px;
      ">✕</button>
    `;
        panel.appendChild(header);

        const rendererControls = document.createElement('div');
        rendererControls.style.cssText = `
      margin-bottom: 10px;
      padding-bottom: 8px;
      border-bottom: 1px solid #0f0;
      display: flex;
      flex-direction: column;
      gap: 6px;
    `;
        rendererControls.innerHTML = `
      <div style="color:#0f0;font-weight:bold;font-size:11px;">Renderer</div>
      <div style="display:flex;gap:6px;">
        <button id="debug-renderer-webgpu" style="flex:1;background:#103040;border:1px solid #37cfff;color:#7dd3fc;padding:4px 6px;cursor:pointer;font-size:10px;border-radius:3px;">WebGPU</button>
        <button id="debug-renderer-webgl" style="flex:1;background:#401028;border:1px solid #ff9ecd;color:#ffd1dc;padding:4px 6px;cursor:pointer;font-size:10px;border-radius:3px;">WebGL2</button>
      </div>
      <div style="display:flex;gap:6px;">
        <button id="debug-wireframe" title="WebGL2 renderer only" style="flex:1;background:#202020;border:1px solid #888;color:#ddd;padding:4px 6px;cursor:pointer;font-size:10px;border-radius:3px;">Wireframe (G)</button>
        <button id="debug-matdebug" title="WebGL2 renderer only" style="flex:1;background:#202020;border:1px solid #888;color:#ddd;padding:4px 6px;cursor:pointer;font-size:10px;border-radius:3px;">Mat Debug (M)</button>
      </div>
      <div id="debug-gpu-features" style="color:#b8e4ff;font-size:10px;line-height:1.35;white-space:pre-wrap;"></div>
      <div style="color:#0f0;font-weight:bold;font-size:11px;">Lightweight GI</div>
      <div style="display:flex;gap:6px;">
        <button id="debug-gi-on" style="flex:1;background:#103018;border:1px solid #7dffb3;color:#b8ffd4;padding:4px 6px;cursor:pointer;font-size:10px;border-radius:3px;">GI on</button>
        <button id="debug-gi-off" style="flex:1;background:#301010;border:1px solid #ff8888;color:#ffd0d0;padding:4px 6px;cursor:pointer;font-size:10px;border-radius:3px;">GI off</button>
      </div>
    `;
        panel.appendChild(rendererControls);
        this.renderGpuFeatures(rendererControls);

        this.mountShadowSoftnessControls(panel);
        this.mountPostfxControls(panel);

        // Stage list
        const stageList = document.createElement('div');
        stageList.id = 'debug-stage-list';
        stageList.style.cssText = `
      display: flex;
      flex-direction: column;
      gap: 6px;
    `;

        Object.keys(DEBUG_STAGES).forEach((stageName) => {
            const stage = stageName as keyof DebugStages;
            const row = this.createStageRow(stage, DEBUG_STAGES[stage]);
            stageList.appendChild(row);
            this.stageElements.set(stage, row);
        });

        panel.appendChild(stageList);

        const actions = document.createElement('div');
        actions.style.cssText = `
      margin-top: 10px;
      display: flex;
      gap: 8px;
    `;
        actions.innerHTML = `
      <button id="debug-export-map" style="
        background: #103820;
        border: 1px solid #37ff85;
        color: #7dffaf;
        padding: 4px 8px;
        cursor: pointer;
        font-size: 10px;
        border-radius: 3px;
      ">Export Map</button>
    `;
        panel.appendChild(actions);

        // Batcher telemetry (live instances/capacity/VRAM estimate)
        const batcherStats = document.createElement('div');
        batcherStats.style.cssText = `
      margin-top: 10px;
      padding: 8px;
      background: rgba(0, 40, 20, 0.35);
      border: 1px solid rgba(55, 255, 133, 0.35);
      border-radius: 4px;
      font-size: 10px;
      line-height: 1.35;
      white-space: pre-wrap;
      color: #9dffc3;
    `;
        batcherStats.textContent = 'Batcher Stats: waiting for world init...';
        this.batcherStatsEl = batcherStats;
        panel.appendChild(batcherStats);

        // Systems budget (shadows / lights / GI / post-FX / particles / bodies / fauna)
        const systemsBudget = document.createElement('div');
        systemsBudget.style.cssText = `
      margin-top: 8px;
      padding: 8px;
      background: rgba(50, 35, 0, 0.35);
      border: 1px solid rgba(255, 196, 84, 0.35);
      border-radius: 4px;
      font-size: 10px;
      line-height: 1.35;
      white-space: pre-wrap;
      color: #ffd9a0;
    `;
        systemsBudget.textContent = 'Systems Budget: waiting for systems...';
        this.systemsBudgetEl = systemsBudget;
        panel.appendChild(systemsBudget);

        this.mountFrameSystems(panel);

        const governor = document.createElement('div');
        governor.style.cssText = `
      margin-top: 8px;
      padding: 8px;
      background: rgba(20, 45, 30, 0.35);
      border: 1px solid rgba(134, 239, 172, 0.35);
      border-radius: 4px;
      font-size: 10px;
      line-height: 1.35;
      white-space: pre-wrap;
      color: #c6f6d5;
    `;
        governor.textContent = 'Quality governor: not running';
        this.governorEl = governor;
        panel.appendChild(governor);

        const fogStats = document.createElement('div');
        fogStats.style.cssText = `
      margin-top: 8px;
      padding: 8px;
      background: rgba(20, 30, 60, 0.35);
      border: 1px solid rgba(125, 211, 252, 0.35);
      border-radius: 4px;
      font-size: 10px;
      line-height: 1.35;
      white-space: pre-wrap;
      color: #b8e4ff;
    `;
        fogStats.textContent = 'Fog: waiting for weather init...';
        this.fogStatsEl = fogStats;
        panel.appendChild(fogStats);

        const lodStats = document.createElement('div');
        lodStats.style.cssText = `
      margin-top: 8px;
      padding: 8px;
      background: rgba(40, 20, 50, 0.35);
      border: 1px solid rgba(255, 153, 255, 0.35);
      border-radius: 4px;
      font-size: 10px;
      line-height: 1.35;
      white-space: pre-wrap;
      color: #f0c8ff;
    `;
        lodStats.textContent = 'LOD: waiting for foliage batchers...';
        this.lodStatsEl = lodStats;
        panel.appendChild(lodStats);

        const lodHighlightBtn = document.createElement('button');
        lodHighlightBtn.id = 'debug-lod-highlight';
        lodHighlightBtn.textContent = 'Highlight LOD blend band';
        lodHighlightBtn.style.cssText = `
      margin-top: 6px;
      width: 100%;
      background: #301838;
      border: 1px solid #ff99ff;
      color: #f0c8ff;
      padding: 4px 8px;
      cursor: pointer;
      font-size: 10px;
      border-radius: 3px;
    `;
        lodHighlightBtn.addEventListener('click', () => {
            this.lodHighlightEnabled = !this.lodHighlightEnabled;
            setFoliageLodDebugHighlight(this.lodHighlightEnabled);
            lodHighlightBtn.style.background = this.lodHighlightEnabled ? '#502060' : '#301838';
            lodHighlightBtn.textContent = this.lodHighlightEnabled
                ? 'LOD blend highlight ON'
                : 'Highlight LOD blend band';
        });
        panel.appendChild(lodHighlightBtn);

        // Instructions
        const instructions = document.createElement('div');
        instructions.style.cssText = `
      margin-top: 12px;
      padding-top: 8px;
      border-top: 1px solid #0f0;
      font-size: 10px;
      color: #888;
      line-height: 1.4;
    `;
        instructions.innerHTML = `
      <div style="color: #0f0; margin-bottom: 4px;">Keyboard Shortcuts:</div>
      <div>• <kbd style="background:#333;padding:1px 4px;border-radius:2px">P</kbd> - Toggle Profiler</div>
      <div>• <kbd style="background:#333;padding:1px 4px;border-radius:2px">O</kbd> - Toggle Startup Overlay</div>
      <div style="margin-top: 6px; color: #0f0;">GI:</div>
      <div>Probe gizmos when <code>?debug=1</code> / <code>?gi=debug</code>. Off restores hemisphere+sun.</div>
      <div style="margin-top: 6px; color: #0f0;">Boot Presets (?boot=):</div>
      <div>scene → sandbox → standard → full</div>
      <div style="margin-top: 6px; color: #0f0;">Status Legend:</div>
      <div>⏳ Loading • ✅ Success • ❌ Failed • ⏭️ Skipped</div>
    `;
        panel.appendChild(instructions);

        // Add to DOM
        document.body.appendChild(panel);
        this.panel = panel;

        // Setup event listeners
        this.setupEventListeners();

        // Start periodic status updates
        this.startStatusUpdates();

        console.log('[DebugPanel] Panel created');
    }

    /**
     * Every scheduler system (#1973): phase, average cost against its budget,
     * and a checkbox that pauses it live. Re-checking a system the circuit
     * breaker tripped re-arms it.
     */
    private mountFrameSystems(panel: HTMLElement): void {
        const wrap = document.createElement('div');
        wrap.style.cssText = `
      margin-top: 8px;
      padding: 8px;
      background: rgba(0, 30, 50, 0.35);
      border: 1px solid rgba(125, 211, 252, 0.35);
      border-radius: 4px;
      font-size: 10px;
      line-height: 1.35;
      color: #b8e4ff;
    `;
        const title = document.createElement('div');
        title.style.cssText = 'font-weight:bold;font-size:11px;';
        title.textContent = 'Frame Systems (avg ms / budget)';
        wrap.appendChild(title);

        const summary = document.createElement('div');
        summary.style.cssText = 'white-space:pre-wrap;margin:2px 0 4px;color:#ddd;';
        wrap.appendChild(summary);
        this.frameSystemsSummaryEl = summary;

        const list = document.createElement('div');
        list.id = 'debug-frame-systems';
        wrap.appendChild(list);
        this.frameSystemsListEl = list;

        panel.appendChild(wrap);
        this.updateFrameSystems();
    }

    private updateFrameSystems(): void {
        const list = this.frameSystemsListEl;
        if (!list) return;
        const stats = frameScheduler.getStats();

        const key = stats.map((s) => `${s.phase}:${s.id}`).join('|');
        if (key !== this.frameSystemsKey) {
            this.frameSystemsKey = key;
            this.frameSystemRows.clear();
            list.replaceChildren();
            for (const s of stats) {
                const row = document.createElement('label');
                row.style.cssText =
                    'display:flex;align-items:center;gap:4px;cursor:pointer;white-space:pre;';
                const box = document.createElement('input');
                box.type = 'checkbox';
                box.style.cssText = 'margin:0;width:11px;height:11px;cursor:pointer;';
                box.addEventListener('change', () => frameScheduler.setEnabled(s.id, box.checked));
                const text = document.createElement('span');
                row.appendChild(box);
                row.appendChild(text);
                list.appendChild(row);
                this.frameSystemRows.set(s.id, { box, text });
            }
        }

        for (const s of stats) {
            const row = this.frameSystemRows.get(s.id);
            if (!row) continue;
            row.box.checked = !s.paused && !s.tripped;
            const cost =
                s.budgetMs === undefined
                    ? s.avgMs.toFixed(2)
                    : `${s.avgMs.toFixed(2)}/${s.budgetMs}${s.overBudget ? '!' : ''}`;
            const flag = s.tripped
                ? ` tripped ×${s.errors}`
                : s.paused
                  ? ' paused'
                  : s.gated
                    ? ' gated'
                    : s.errors > 0
                      ? ` ×${s.errors}`
                      : '';
            row.text.textContent = `${s.phase.padEnd(11)} ${s.id.padEnd(22)} ${cost}${flag}`;
            row.text.style.color = s.tripped
                ? '#ff8888'
                : s.overBudget
                  ? '#ffc454'
                  : s.paused || s.gated
                    ? '#888'
                    : '#b8e4ff';
        }

        if (this.frameSystemsSummaryEl) {
            const gpu = getAverageGpuFrameTime();
            const cpu = stats.reduce((sum, s) => sum + s.avgMs, 0);
            this.frameSystemsSummaryEl.textContent =
                `CPU ${cpu.toFixed(2)} ms  GPU ${gpu === null ? 'n/a' : `${gpu.toFixed(2)} ms`}\n` +
                `fixed tick ${frameScheduler.fixedTick}  dropped ${frameScheduler.droppedSeconds.toFixed(2)} s`;
        }
    }

    /** Optional device features (granted ✓ / missing ·) and the swap-chain range. */
    private renderGpuFeatures(container: HTMLElement): void {
        const el = container.querySelector<HTMLElement>('#debug-gpu-features');
        if (!el) return;
        const caps = getPlatformCapabilities();
        const rows = GPU_OPTIONAL_FEATURES.map(
            (name) => `${caps.gpu.has(name) ? '✓' : '·'} ${name}`
        );
        el.textContent =
            `${caps.backend} · ${caps.hdr.extendedRange ? 'HDR extended' : 'SDR'} swap chain\n` +
            rows.join('\n');
    }

    private mountShadowSoftnessControls(panel: HTMLElement): void {
        const wrap = document.createElement('div');
        wrap.style.cssText = `
      margin-bottom: 10px;
      padding-bottom: 8px;
      border-bottom: 1px solid #0f0;
      display: flex;
      flex-direction: column;
      gap: 6px;
    `;

        const title = document.createElement('div');
        title.style.cssText = 'color:#f9e2af;font-weight:bold;font-size:11px;';
        title.textContent = 'Shadow softness';
        wrap.appendChild(title);

        const readout = document.createElement('div');
        readout.id = 'debug-shadow-soft-readout';
        readout.style.cssText = 'color:#ddd;font-size:10px;line-height:1.35;';
        wrap.appendChild(readout);

        const slider = document.createElement('input');
        slider.type = 'range';
        slider.min = '0';
        slider.max = '1';
        slider.step = '0.05';
        slider.id = 'debug-shadow-soft';
        slider.style.cssText = 'width:100%;accent-color:#f9e2af;';
        slider.addEventListener('input', () => {
            setShadowSoftness(Number.parseFloat(slider.value));
            this.paintShadowSoftness(slider, readout);
        });
        wrap.appendChild(slider);

        const pcssRow = document.createElement('label');
        pcssRow.style.cssText =
            'display:flex;align-items:center;gap:6px;color:#ddd;font-size:10px;cursor:pointer;';
        const pcss = document.createElement('input');
        pcss.type = 'checkbox';
        pcss.id = 'debug-shadow-pcss';
        pcss.addEventListener('change', () => {
            setShadowPcssEnabled(pcss.checked);
            this.paintShadowSoftness(slider, readout);
        });
        pcssRow.appendChild(pcss);
        pcssRow.appendChild(document.createTextNode('PCSS contact term (cheap)'));
        wrap.appendChild(pcssRow);

        panel.appendChild(wrap);
        this.paintShadowSoftness(slider, readout);
    }

    private paintShadowSoftness(slider?: HTMLInputElement, readout?: HTMLElement): void {
        const state = window.__shadowSoftness ?? getShadowSoftnessState();
        const sliderEl =
            slider ?? (this.panel?.querySelector('#debug-shadow-soft') as HTMLInputElement | null);
        const readoutEl =
            readout ??
            (this.panel?.querySelector('#debug-shadow-soft-readout') as HTMLElement | null);
        const pcssEl = this.panel?.querySelector('#debug-shadow-pcss') as HTMLInputElement | null;
        if (sliderEl) sliderEl.value = String(state.softness);
        if (pcssEl) pcssEl.checked = state.pcssEnabled;
        if (readoutEl) {
            const maps = Math.max(1, state.cascades || 1);
            readoutEl.textContent =
                `${state.kernel}×${state.kernel}  radius ${state.radius.toFixed(2)} tex  ` +
                `${state.tapsPerCascade} taps × ${maps} maps`;
        }
    }

    private mountPostfxControls(panel: HTMLElement): void {
        const wrap = document.createElement('div');
        wrap.style.cssText =
            'margin-top:10px;padding:8px;background:rgba(40,20,50,0.35);border:1px solid rgba(255,180,220,0.35);border-radius:4px;';
        const title = document.createElement('div');
        title.style.cssText = 'color:#ffb3d9;font-weight:bold;font-size:11px;';
        title.textContent = 'Bloom / AO';
        wrap.appendChild(title);

        const addSlider = (
            label: string,
            id: string,
            value: number,
            onInput: (n: number) => void
        ) => {
            const row = document.createElement('label');
            row.style.cssText = 'display:block;color:#ddd;font-size:10px;margin-top:6px;';
            row.textContent = label;
            const slider = document.createElement('input');
            slider.type = 'range';
            slider.min = '0';
            slider.max = '1';
            slider.step = '0.01';
            slider.value = String(value);
            slider.id = id;
            slider.style.cssText = 'width:100%;accent-color:#ffb3d9;';
            slider.addEventListener('input', () => onInput(Number.parseFloat(slider.value)));
            wrap.appendChild(row);
            wrap.appendChild(slider);
        };

        addSlider('Threshold', 'debug-bloom-threshold', uBloomThreshold.value, (n) => {
            uBloomThreshold.value = n;
        });
        addSlider('Radius', 'debug-bloom-radius', uBloomRadius.value, (n) => {
            uBloomRadius.value = n;
        });
        addSlider(
            'AO strength',
            'debug-ao-strength',
            uAoStrength.value || CONFIG.postfx.aoStrength,
            (n) => {
                uAoStrength.value = n;
            }
        );

        const aoRow = document.createElement('div');
        aoRow.style.cssText = 'display:flex;gap:6px;margin-top:6px;';
        const aoOn = document.createElement('button');
        aoOn.textContent = 'AO on';
        aoOn.style.cssText =
            'flex:1;background:#103018;border:1px solid #7dffb3;color:#b8ffd4;padding:4px 6px;cursor:pointer;font-size:10px;border-radius:3px;';
        aoOn.addEventListener('click', () => {
            uAoStrength.value = CONFIG.postfx.aoStrength;
        });
        const aoOff = document.createElement('button');
        aoOff.textContent = 'AO off';
        aoOff.style.cssText =
            'flex:1;background:#301010;border:1px solid #ff8888;color:#ffd0d0;padding:4px 6px;cursor:pointer;font-size:10px;border-radius:3px;';
        aoOff.addEventListener('click', () => {
            uAoStrength.value = 0;
        });
        aoRow.appendChild(aoOn);
        aoRow.appendChild(aoOff);
        wrap.appendChild(aoRow);
        panel.appendChild(wrap);
    }

    /**
     * Create a stage row element
     */
    private createStageRow(stage: keyof DebugStages, enabled: boolean): HTMLElement {
        const row = document.createElement('div');
        row.style.cssText = `
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 4px;
      background: rgba(255, 255, 255, 0.05);
      border-radius: 3px;
      transition: background 0.2s;
    `;
        row.setAttribute('data-stage', stage);

        // Checkbox
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = enabled;
        checkbox.id = `debug-${stage}`;
        checkbox.style.cssText = `
      cursor: pointer;
      width: 14px;
      height: 14px;
    `;

        // Label
        const label = document.createElement('label');
        label.htmlFor = `debug-${stage}`;
        label.textContent = stage;
        label.style.cssText = `
      flex: 1;
      cursor: pointer;
      user-select: none;
      font-size: 11px;
    `;

        // Status indicator
        const status = document.createElement('span');
        status.className = 'stage-status';
        status.textContent = '⏸️';
        status.style.cssText = `
      font-size: 14px;
    `;

        // Duration display
        const duration = document.createElement('span');
        duration.className = 'stage-duration';
        duration.textContent = '';
        duration.style.cssText = `
      font-size: 10px;
      color: #888;
      min-width: 40px;
      text-align: right;
    `;

        // Event listener
        checkbox.addEventListener('change', (e) => {
            const target = e.target as HTMLInputElement;
            StageLoader.toggleStage(stage, target.checked);
        });

        row.appendChild(checkbox);
        row.appendChild(label);
        row.appendChild(status);
        row.appendChild(duration);

        return row;
    }

    /**
     * Setup event listeners
     */
    private setupEventListeners(): void {
        // Close button
        const closeBtn = document.getElementById('debug-panel-close');
        if (closeBtn) {
            closeBtn.addEventListener('click', () => {
                this.hide();
            });
        }

        const exportBtn = document.getElementById('debug-export-map');
        if (exportBtn) {
            exportBtn.addEventListener('click', async () => {
                if (!window.exportCurrentWorldToMap) {
                    console.warn('[DebugPanel] exportCurrentWorldToMap is not available yet');
                    return;
                }
                exportBtn.setAttribute('disabled', 'true');
                try {
                    const result = await window.exportCurrentWorldToMap({
                        download: true,
                        fileName: 'canonical-part1-map.json',
                        sourceLabel: 'debug-panel-export',
                        includeInstancedFallback: true,
                    });
                    console.log(`[DebugPanel] Exported ${result.stats.totalEntities} entities.`);
                } catch (error) {
                    console.error('[DebugPanel] Failed to export map:', error);
                } finally {
                    exportBtn.removeAttribute('disabled');
                }
            });
        }

        const setRendererBtn = (id: string, backend: RendererBackend) => {
            const btn = document.getElementById(id);
            if (!btn) return;
            btn.addEventListener('click', () => switchRendererPreference(backend));
        };
        setRendererBtn('debug-renderer-webgpu', 'webgpu');
        setRendererBtn('debug-renderer-webgl', 'webgl');

        const giOn = document.getElementById('debug-gi-on');
        const giOff = document.getElementById('debug-gi-off');
        giOn?.addEventListener('click', () => setIrradianceEnabled(true));
        giOff?.addEventListener('click', () => setIrradianceEnabled(false));

        const wireframeBtn = document.getElementById('debug-wireframe');
        if (wireframeBtn) {
            wireframeBtn.addEventListener('click', () => {
                window.candy_set_webgl_debug_mode?.('wireframe', true);
            });
        }

        const matDebugBtn = document.getElementById('debug-matdebug');
        if (matDebugBtn) {
            matDebugBtn.addEventListener('click', () => {
                window.candy_set_webgl_debug_mode?.('material', true);
            });
        }

        // Keyboard shortcut to toggle panel (D key)
        document.addEventListener('keydown', (e) => {
            if (e.key === 'd' || e.key === 'D') {
                if (DEBUG_CONFIG.enabled) {
                    if (this.panel && this.panel.style.display !== 'none') {
                        this.hide();
                    } else {
                        this.show();
                    }
                }
            }
        });
    }

    /**
     * Start periodic status updates
     */
    private startStatusUpdates(): void {
        // Update every 500ms
        this.updateInterval = window.setInterval(() => {
            this.updateStatuses();
        }, 500);
    }

    /**
     * Update stage statuses in the UI
     */
    private updateStatuses(): void {
        const statuses = getAllStageStatuses();

        statuses.forEach((metadata, stage) => {
            const row = this.stageElements.get(stage);
            if (!row) return;

            const statusEl = row.querySelector('.stage-status') as HTMLElement;
            const durationEl = row.querySelector('.stage-duration') as HTMLElement;

            if (!statusEl || !durationEl) return;

            // Update status icon and color
            switch (metadata.status) {
                case StageStatus.PENDING:
                    statusEl.textContent = '⏸️';
                    row.style.background = 'rgba(255, 255, 255, 0.05)';
                    break;
                case StageStatus.LOADING:
                    statusEl.textContent = '⏳';
                    row.style.background = 'rgba(255, 255, 0, 0.1)';
                    break;
                case StageStatus.SUCCESS:
                    statusEl.textContent = '✅';
                    row.style.background = 'rgba(0, 255, 0, 0.1)';
                    break;
                case StageStatus.FAILED:
                    statusEl.textContent = '❌';
                    row.style.background = 'rgba(255, 0, 0, 0.1)';
                    break;
                case StageStatus.SKIPPED:
                    statusEl.textContent = '⏭️';
                    row.style.background = 'rgba(128, 128, 128, 0.1)';
                    break;
            }

            // Update duration
            if (metadata.duration !== undefined) {
                durationEl.textContent = `${metadata.duration.toFixed(0)}ms`;
            } else {
                durationEl.textContent = '';
            }

            // Add error tooltip
            if (metadata.error) {
                row.title = `Error: ${metadata.error}`;
                row.style.cursor = 'help';
            }
        });

        this.updateBatcherStats();
        this.updateSystemsBudget();
        this.updateFrameSystems();
        this.updateGovernor();
        this.updateFogStats();
        this.updateLodStats();
        this.paintShadowSoftness();
    }

    private updateLodStats(): void {
        if (!this.lodStatsEl) return;
        const s = getFoliageLodStats();
        if (s.total === 0) {
            this.lodStatsEl.textContent = 'LOD: no tracked instances yet';
            return;
        }
        this.lodStatsEl.textContent =
            `Foliage LOD Tiers\n` +
            `Hero ${s.hero}  Mid ${s.mid}  Far ${s.far}  Culled ${s.culled}\n` +
            `Impostors ${s.impostors}  Blend band ${s.blendBand}\n` +
            `Total tracked ${s.total}`;
    }

    /**
     * Live counts for every budgeted system, each against its cap. Systems that
     * are off (low tier / CI / feature flag) still get a line saying so — a
     * missing row means the module never loaded, which is itself information.
     */
    private updateSystemsBudget(): void {
        if (!this.systemsBudgetEl) return;

        const lines: string[] = ['Systems Budget (caps enforced)'];
        for (const row of collectSystemsBudget()) {
            const t = row.telemetry;
            if (!t) {
                lines.push(`${row.budget.label}: not registered`);
                continue;
            }
            if (!t.enabled) {
                lines.push(`${row.budget.label}: off — ${t.reason ?? 'disabled'}`);
                continue;
            }

            const counts = Object.entries(t.counts ?? {})
                .map(([cap, value]) => {
                    const limit = row.budget.caps[cap];
                    const marker = row.overCaps.includes(cap) ? '!' : '';
                    return limit === undefined
                        ? `${cap} ${value}`
                        : `${cap} ${value}/${limit}${marker}`;
                })
                .join('  ');

            const cost: string[] = [];
            if (typeof t.frameMs === 'number') {
                cost.push(
                    `${t.frameMs.toFixed(2)}/${row.budget.frameMs.toFixed(1)}ms${row.overFrameMs ? '!' : ''}`
                );
            }
            if (typeof t.vramMb === 'number' && row.budget.vramMb > 0) {
                cost.push(`${t.vramMb.toFixed(1)}/${row.budget.vramMb}MB`);
            }
            if (t.detail) cost.push(t.detail);
            lines.push(
                `${row.budget.label}: ${counts}${cost.length ? `  ${cost.join('  ')}` : ''}`
            );
        }

        const violations = getBudgetCapViolations();
        if (violations.length > 0) {
            lines.push('Rejected by cap:');
            for (const v of violations) {
                lines.push(
                    `  ${v.system}.${v.cap} limit ${v.limit} peak ${v.peakRequested} ×${v.hits}`
                );
            }
        }

        this.systemsBudgetEl.textContent = lines.join('\n');
    }

    private updateGovernor(): void {
        const governor = window.__qualityGovernor;
        if (this.governorEl && governor) this.governorEl.textContent = governor.describe();
    }

    private updateFogStats(): void {
        if (!this.fogStatsEl) return;
        const t = getFogTelemetry();
        this.fogStatsEl.textContent =
            `Fog Distances\n` +
            `Target  near ${t.targetNear.toFixed(1)}  far ${t.targetFar.toFixed(1)}\n` +
            `Scene   near ${t.currentNear.toFixed(1)}  far ${t.currentFar.toFixed(1)}\n` +
            `TSL     near ${t.tslNear.toFixed(1)}  far ${t.tslFar.toFixed(1)}\n` +
            `Cam far ${t.cameraFar.toFixed(0)}  fov ${t.cameraFov.toFixed(0)}  Y ${t.playerY.toFixed(1)}\n` +
            `Day bias ${t.dayNightBias.toFixed(2)}`;
    }

    private updateBatcherStats(): void {
        if (!this.batcherStatsEl) return;
        const provider = window.__getBatcherTelemetry;
        if (!provider) {
            this.batcherStatsEl.textContent = 'Batcher Stats: unavailable';
            return;
        }
        const telemetry = provider();
        const topEntries = telemetry.entries
            .slice()
            .sort((a, b) => b.instances - a.instances)
            .slice(0, 5);
        const bytesToMb = (bytes: number): string => `${(bytes / (1024 * 1024)).toFixed(2)}MB`;
        const rows = topEntries.map((entry) => {
            const utilization = entry.capacity > 0 ? (entry.instances / entry.capacity) * 100 : 0;
            return `${entry.label.padEnd(18)} ${String(entry.instances).padStart(4)}/${String(entry.capacity).padEnd(4)} ${utilization.toFixed(0).padStart(3)}%`;
        });
        this.batcherStatsEl.textContent =
            `Batcher Stats\n` +
            `Instances: ${telemetry.totalInstances}/${telemetry.totalCapacity}  Draws: ${telemetry.totalDrawCalls}\n` +
            `Est. VRAM: ${bytesToMb(telemetry.totalEstimatedVramBytes)}\n` +
            rows.join('\n');
    }

    /**
     * Show the debug panel
     */
    show(): void {
        if (this.panel) {
            this.panel.style.display = 'block';
        }
    }

    /**
     * Hide the debug panel
     */
    hide(): void {
        if (this.panel) {
            this.panel.style.display = 'none';
        }
    }

    /**
     * Destroy the debug panel
     */
    destroy(): void {
        if (this.updateInterval !== null) {
            clearInterval(this.updateInterval);
            this.updateInterval = null;
        }

        if (this.panel) {
            this.panel.remove();
            this.panel = null;
        }

        this.stageElements.clear();
    }
}

// Singleton instance
let debugPanelInstance: DebugPanel | null = null;

/**
 * Get or create the debug panel instance
 */
export function getDebugPanel(): DebugPanel {
    if (!debugPanelInstance) {
        debugPanelInstance = new DebugPanel();
    }
    return debugPanelInstance;
}

/**
 * Initialize debug panel if debug mode is enabled
 */
export function initDebugPanel(): void {
    if (DEBUG_CONFIG.enabled) {
        registerAllSystemTelemetry();
        const panel = getDebugPanel();
        panel.createPanel();
        window.__getFogTelemetry = getFogTelemetry;
        console.log(
            '%c[Debug] Panel initialized. Press D to toggle visibility.',
            'color: cyan; font-weight: bold'
        );
    }
}
