import { Check, ChevronDown, Search } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

export interface SelectOption {
  value: string;
  label: string;
  description?: string;
  status?: string;
}

export function Select({ value, options, onChange, ariaLabel, ariaDescribedBy, disabled = false, placeholder = "Select…", searchable = false, searchPlaceholder = "Search…" }: { value: string; options: SelectOption[]; onChange: (value: string) => void; ariaLabel: string; ariaDescribedBy?: string; disabled?: boolean; placeholder?: string; searchable?: boolean; searchPlaceholder?: string }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [dropUp, setDropUp] = useState(false);
  const [menuHeight, setMenuHeight] = useState<number | undefined>(undefined);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const cssLimitRef = useRef<number | undefined>(undefined);
  const listId = useId();
  const selected = options.find((option) => option.value === value);
  const needle = query.trim().toLowerCase();
  const matched = needle ? options.filter((option) => [option.label, option.value, option.description || "", option.status || ""].join(" ").toLowerCase().includes(needle)) : options;

  function close() {
    setQuery("");
    setOpen(false);
  }

  function choose(option: SelectOption) {
    onChange(option.value);
    close();
  }

  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => { if (!rootRef.current?.contains(event.target as Node)) close(); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("mousedown", outside); document.removeEventListener("keydown", escape); };
  }, [open]);

  // The menu opens downward by default. A trigger near the bottom of the viewport gets an upward menu
  // that is capped to the space which is actually available.
  useLayoutEffect(() => {
    if (!open) { cssLimitRef.current = undefined; setDropUp(false); setMenuHeight(undefined); return; }
    const place = () => {
      const menu = menuRef.current;
      const trigger = rootRef.current?.querySelector<HTMLElement>(".ark-select-trigger");
      if (!menu || !trigger) return;
      if (cssLimitRef.current === undefined) {
        const limit = Number.parseFloat(getComputedStyle(menu).maxHeight);
        cssLimitRef.current = Number.isFinite(limit) ? limit : Number.POSITIVE_INFINITY;
      }
      const rect = trigger.getBoundingClientRect();
      const gap = 5;
      const margin = 8;
      const spaceBelow = window.innerHeight - rect.bottom - gap - margin;
      const spaceAbove = rect.top - gap - margin;
      const up = spaceBelow < Math.min(menu.scrollHeight, 160) && spaceAbove > spaceBelow;
      setDropUp(up);
      setMenuHeight(Math.min(cssLimitRef.current, Math.max(96, up ? spaceAbove : spaceBelow)));
    };
    place();
    window.addEventListener("resize", place);
    document.addEventListener("scroll", place, true);
    return () => { window.removeEventListener("resize", place); document.removeEventListener("scroll", place, true); };
  }, [open, matched.length]);

  return <div className={`ark-select ${open ? "open" : ""} ${dropUp ? "drop-up" : ""}`} ref={rootRef}>
    <button type="button" className="ark-select-trigger" aria-label={ariaLabel} aria-describedby={ariaDescribedBy} aria-haspopup="listbox" aria-expanded={open} aria-controls={listId} disabled={disabled} onClick={() => open ? close() : setOpen(true)}>
      <span>{selected?.label || placeholder}</span>{selected?.status && <small title={selected.status}>{selected.status}</small>}<ChevronDown size={14} />
    </button>
    {open && <div className="ark-select-menu" ref={menuRef} id={listId} role="listbox" aria-label={ariaLabel} style={menuHeight === undefined ? undefined : { maxHeight: menuHeight }}>
      {searchable && <div className="ark-select-search"><Search size={13} aria-hidden="true" /><input type="text" autoFocus value={query} placeholder={searchPlaceholder} aria-label={`Search ${ariaLabel}`} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key !== "Enter" || event.nativeEvent.isComposing) return; const first = matched[0]; if (first) choose(first); }} /></div>}
      {matched.map((option) => <button type="button" role="option" aria-selected={option.value === value} className={option.value === value ? "selected" : ""} key={option.value} onClick={() => choose(option)}>
        <span className="ark-select-check">{option.value === value && <Check size={13} />}</span><span className="ark-select-copy"><strong title={option.label}>{option.label}</strong>{option.description && <small title={option.description}>{option.description}</small>}</span>{option.status && <em title={option.status}>{option.status}</em>}
      </button>)}
      {matched.length === 0 && <div className="ark-select-empty" role="presentation">{options.length === 0 ? "No options available" : "No options match this search"}</div>}
    </div>}
  </div>;
}
