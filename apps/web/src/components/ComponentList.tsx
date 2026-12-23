/**
 * Floating "Components" list for 3D views (equipment twins, site block, asset explorer): every selectable registry asset of
 * the view, grouped when a group is given. Hover highlights the asset in 3D, click selects it (and the view may fly to it),
 * "Highlight all" outlines every selectable asset. A red dot marks an active detector alarm.
 */
export interface ComponentItem { id: string; name: string; tag: string; alarm?: boolean; group?: string }

export function ComponentList({ title, items, selected, hovered, onHover, onPick, showAll, onShowAll, testId, className = 'left-2 top-9' }: {
  title: string; items: ComponentItem[]; selected?: string; hovered?: string; onHover: (id?: string) => void; onPick: (id: string) => void;
  showAll: boolean; onShowAll: (v: boolean) => void; testId?: string; className?: string;
}) {
  let last: string | undefined;
  return (
    <div className={`absolute z-40 flex max-h-[calc(100%-5rem)] w-64 flex-col overflow-hidden rounded-md border border-line-strong bg-panel/95 text-[11px] shadow-lg backdrop-blur ${className}`}
      data-component-list={testId}>
      <div className="flex items-center justify-between gap-2 border-b border-line px-2.5 py-1.5">
        <span className="font-semibold uppercase tracking-wider text-ink-3">Components · {items.length}</span>
        <label className="flex cursor-pointer items-center gap-1 text-ink-2"><input type="checkbox" checked={showAll} onChange={e => onShowAll(e.target.checked)} />Highlight all</label>
      </div>
      <ul className="min-h-0 overflow-y-auto py-1" role="listbox" aria-label={`${title} components`}>
        {items.map(it => {
          const header = it.group && it.group !== last ? it.group : undefined;
          last = it.group;
          const sel = selected === it.id;
          return (
            <li key={it.id} role="option" aria-selected={sel}>
              {header && <div className="px-2.5 pb-0.5 pt-1.5 text-[9.5px] font-semibold uppercase tracking-wider text-ink-3">{header}</div>}
              <button type="button" onClick={() => onPick(it.id)} onMouseEnter={() => onHover(it.id)} onMouseLeave={() => onHover(undefined)}
                onFocus={() => onHover(it.id)} onBlur={() => onHover(undefined)} title="Select and fly to this component"
                className={`flex w-full items-center gap-2 px-2.5 py-1 text-left ${sel ? 'bg-accent/20 text-accent' : hovered === it.id ? 'bg-white/5 text-ink' : 'text-ink-2 hover:bg-white/5'}`}>
                <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${it.alarm ? 'bg-red-500' : sel ? 'bg-accent' : 'bg-ink-3/60'}`} aria-hidden />
                <span className="min-w-0 flex-1 truncate">{it.name}</span>
                <span className="shrink-0 font-mono text-[9px] text-ink-3">{it.tag}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <div className="border-t border-line px-2.5 py-1 text-[10px] text-ink-3">Hover to highlight · click to select and fly to · red dot: active alarm</div>
    </div>
  );
}
