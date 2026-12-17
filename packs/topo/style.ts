/**
 * Topo's styles: the Apps catalog (/apps), App Dossier (/apps/:id), host slots, and quiet drift
 * disclosures. Colours come from Dovre's tokens so light and dark follow the app; ok, warn and bad
 * mean status only. Every selector is scoped under `.topo-*`.
 */
export const CSS = String.raw`
.topo-filters { display: flex; flex-wrap: wrap; gap: 10px 18px; align-items: center; margin-bottom: 14px; }
.topo-fgroup { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.topo-flabel { font-size: var(--fs-xs); text-transform: uppercase; letter-spacing: 0.1em; color: var(--ink-3); font-weight: 600; margin-right: 2px; }

.topo-gi { width: 12px; height: 10px; flex: none; margin-right: 2px; vertical-align: -1px; }
.topo-g { fill: var(--ink-2); }
.topo-g.miss { fill: var(--bad-soft); stroke: var(--bad); stroke-width: 1.5; }
.topo-g.repo { fill: none; stroke: var(--ink-3); stroke-dasharray: 2 1.5; }

.topo-chips { margin: 0; display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: center; }
.topo-pchip { display: inline-flex; align-items: center; gap: 4px; font-size: var(--fs-s); padding: 3px 9px; border-radius: var(--r-s); border: 1px solid var(--line-2); background: var(--surface); color: var(--ink); text-decoration: none; }
a.topo-pchip:hover { background: var(--hover); }
.topo-pchip.on { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); }
.topo-pchip.dep { text-decoration: line-through; color: var(--ink-3); }
.topo-pchip.warn { border-color: var(--warn); background: var(--warn-soft); }
.topo-pchip.svc { border-style: dashed; color: var(--ink-2); }

.topo-tw { overflow-x: auto; }
.topo-table { width: 100%; border-collapse: collapse; font-size: var(--fs-s); }
.topo-table th, .topo-table td { text-align: left; padding: 9px 12px; border-top: 1px solid var(--line); font-weight: 400; color: var(--ink-2); vertical-align: top; }
.topo-table thead th { font-size: var(--fs-xs); color: var(--ink-3); background: var(--surface-2); white-space: nowrap; }
.topo-table tbody th { font-weight: 500; color: var(--ink); }
.topo-table tr.on { background: var(--accent-soft); }
.topo-table tr.topo-group th { background: var(--surface-2); font-size: var(--fs-xs); text-transform: uppercase; letter-spacing: 0.12em; color: var(--ink-3); font-weight: 600; padding: 6px 12px; }
.topo-appname { font-weight: 600; color: var(--ink); text-decoration: none; }
.topo-appname:hover { text-decoration: underline; }
.topo-repo { display: block; margin-top: 1px; }
.topo-desc { margin-top: 3px; font-size: var(--fs-xs); color: var(--ink-3); max-width: 44ch; white-space: normal; }
.topo-meta-pills { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
.topo-health { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; font-size: var(--fs-xs); }
.topo-hdot { width: 8px; height: 8px; border-radius: 50%; flex: none; background: var(--ok); }
.topo-hdot.warn { background: var(--warn); }
.topo-hdot.bad { background: var(--bad); }
.topo-cell-sub { font-size: var(--fs-xs); color: var(--ink-3); white-space: nowrap; }

.topo-attention { margin-top: 16px; background: var(--surface); border: 1px solid var(--line); border-radius: var(--r); }
.topo-attention > summary { cursor: pointer; padding: 11px 14px; font-size: var(--fs-s); color: var(--ink-2); font-weight: 500; }
.topo-attention-body { padding: 0 0 8px; border-top: 1px solid var(--line); }

.topo-crumb { margin: 0 0 10px; font-size: var(--fs-s); }
.topo-crumb a { color: var(--ink-3); text-decoration: none; }
.topo-crumb a:hover { color: var(--ink); text-decoration: underline; }

.topo-head { background: var(--surface); border: 1px solid var(--line); border-radius: var(--r); box-shadow: var(--shadow); padding: 18px 20px; display: flex; flex-direction: column; gap: 10px; margin-bottom: 16px; }
.topo-ch { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.topo-ch h2 { margin: 0; font-size: var(--fs-l); font-weight: 600; overflow-wrap: anywhere; }
.topo-sub { margin: 0; font-size: var(--fs-xs); color: var(--ink-3); overflow-wrap: anywhere; }
.topo-about { margin: 0; font-size: var(--fs-s); color: var(--ink-2); }

.topo-dossier { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 14px; margin-bottom: 16px; }
.topo-slot { background: var(--surface); border: 1px solid var(--line); border-radius: var(--r); padding: 14px 16px; display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.topo-slot-head { margin: 0; font-size: var(--fs-xs); letter-spacing: 0.14em; text-transform: uppercase; color: var(--ink-3); font-weight: 600; }
.topo-slot-body { display: flex; flex-direction: column; gap: 8px; font-size: var(--fs-s); min-width: 0; }
.topo-prs, .topo-moves { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; font-size: var(--fs-s); }
.topo-prs li, .topo-moves li { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; overflow-wrap: anywhere; }

.topo-arch { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 16px; margin-bottom: 16px; }
.topo-panel { background: var(--surface); border: 1px solid var(--line); border-radius: var(--r); padding: 16px 18px; display: flex; flex-direction: column; gap: 14px; min-width: 0; }
.topo-cs { display: flex; flex-direction: column; gap: 8px; }
.topo-cs h3 { width: 100%; margin: 0; font-size: var(--fs-xs); letter-spacing: 0.14em; text-transform: uppercase; color: var(--ink-3); font-weight: 600; }

.topo-card { background: var(--surface); border: 1px solid var(--line); border-radius: var(--r); box-shadow: var(--shadow); padding: 18px 20px; display: flex; flex-direction: column; gap: 14px; margin-bottom: 16px; }
.topo-drift { background: var(--surface); border: 1px solid var(--line); border-radius: var(--r); }
.topo-drift > summary { cursor: pointer; padding: 12px 16px; font-size: var(--fs-s); color: var(--ink-2); display: flex; align-items: center; gap: 8px; }
.topo-drift-body { padding: 12px 16px 16px; border-top: 1px solid var(--line); display: flex; flex-direction: column; gap: 10px; }
.topo-drift-clear { padding: 10px 14px; display: flex; align-items: center; gap: 10px; font-size: var(--fs-s); color: var(--ink-3); }

.topo-f { padding: 10px 12px; border-radius: var(--r-s); background: var(--surface-2); border: 1px solid var(--line); font-size: var(--fs-s); color: var(--ink-2); overflow-wrap: anywhere; }
.topo-fix { display: block; margin-top: 4px; }
.topo-sev { font-size: var(--fs-xs); font-weight: 600; padding: 1px 6px; border-radius: 5px; white-space: nowrap; }
.topo-sev.bad { background: var(--bad-soft); color: var(--bad); }
.topo-sev.warn { background: var(--warn-soft); color: var(--warn); }
.topo-sev.ok { background: var(--ok-soft); color: var(--ok); }
.topo-none { margin: 0; font-size: var(--fs-s); color: var(--ink-3); }
.topo-runs { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; font-size: var(--fs-s); }
.topo-runs li { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; }
.topo-rn { flex: 1 1 12ch; min-width: 12ch; overflow-wrap: anywhere; }
.topo-envs { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 4px; max-width: 100%; }
.topo-runs li .topo-envs, .topo-comps li .topo-envs { margin-left: auto; }
.topo-comps { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; font-size: var(--fs-s); }
.topo-comps li { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; }
.topo-owns { min-width: 0; overflow-wrap: anywhere; }
.topo-env { min-width: 0; max-width: 100%; overflow-wrap: anywhere; font-size: var(--fs-xs); padding: 0 6px; border-radius: 5px; background: var(--surface-2); border: 1px solid var(--line); color: var(--ink-2); }
.topo-env.miss { background: var(--bad-soft); border-color: var(--bad); color: var(--bad); }
.topo-quiet { padding: 10px 12px; border-top: 1px solid var(--line); font-size: var(--fs-s); color: var(--ink-3); }
.topo-quiet summary { cursor: pointer; }
.topo-quiet .topo-chips { margin-top: 8px; }
`;
