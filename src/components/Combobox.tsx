import { useEffect, useId, useMemo, useRef, useState } from 'react';

interface Props {
  value: string;
  onChange: (v: string) => void;
  options: string[];
  placeholder?: string;
  loading?: boolean;
  /** Accept values that aren't in the option list */
  allowCustom?: boolean;
  /** Show a first "empty" option with this label (selecting it clears the value) */
  emptyLabel?: string;
  onOpen?: () => void;
  className?: string;
  autoFocus?: boolean;
  ariaLabel?: string;
}

const MAX_SHOWN = 300;

export function Combobox({ value, onChange, options, placeholder, loading, allowCustom, emptyLabel, onOpen, className, autoFocus, ariaLabel }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const id = useId();

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = q ? options.filter((o) => o.toLowerCase().includes(q)) : options;
    // Prefix matches first
    if (q) list = [...list].sort((a, b) => Number(!a.toLowerCase().startsWith(q)) - Number(!b.toLowerCase().startsWith(q)));
    const out: { value: string; label: string; empty?: boolean; custom?: boolean }[] = [];
    if (emptyLabel && !q) out.push({ value: '', label: emptyLabel, empty: true });
    for (const o of list.slice(0, MAX_SHOWN)) out.push({ value: o, label: o });
    // Free text goes last, so Enter picks the best real match when there is one
    if (allowCustom && q && !options.some((o) => o === query.trim())) out.push({ value: query.trim(), label: `Use “${query.trim()}”`, custom: true });
    return out;
  }, [options, query, emptyLabel, allowCustom]);

  useEffect(() => setActive(0), [query, open]);

  useEffect(() => {
    if (!open) return;
    const el = listRef.current?.children[active] as HTMLElement | undefined;
    el?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  const choose = (v: string) => {
    onChange(v);
    setOpen(false);
    setQuery('');
  };

  const openList = () => {
    if (!open) {
      setOpen(true);
      setQuery('');
      onOpen?.();
    }
  };

  return (
    <div className={`combo ${className ?? ''}`}>
      <input
        ref={inputRef}
        role="combobox"
        aria-expanded={open}
        aria-controls={id}
        aria-label={ariaLabel}
        title={!open && value ? value : undefined}
        autoFocus={autoFocus}
        value={open ? query : value}
        placeholder={open && value ? value : placeholder}
        onFocus={openList}
        onClick={openList}
        onChange={(e) => {
          setQuery(e.target.value);
          if (!open) setOpen(true);
        }}
        onBlur={() => {
          if (allowCustom && open && query.trim() && query.trim() !== value) onChange(query.trim());
          setOpen(false);
          setQuery('');
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (!open) openList();
            else setActive((a) => Math.min(items.length - 1, a + 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(0, a - 1));
          } else if (e.key === 'Enter') {
            if (open && items[active]) {
              e.preventDefault();
              choose(items[active].value);
            }
          } else if (e.key === 'Escape') {
            if (open) {
              e.stopPropagation();
              setOpen(false);
              setQuery('');
            }
          } else if (e.key === 'Tab' && open && query && items[active] && !items[active].empty) {
            choose(items[active].value);
          }
        }}
      />
      {value && !open && (
        <button type="button" className="combo-clear" tabIndex={-1} aria-label="Clear" onMouseDown={(e) => e.preventDefault()} onClick={(e) => (e.preventDefault(), choose(''))}>
          ×
        </button>
      )}
      {open && (
        <ul className="combo-list" id={id} role="listbox" ref={listRef} onMouseDown={(e) => e.preventDefault()}>
          {loading && <li className="combo-hint">Loading…</li>}
          {!loading && items.length === 0 && <li className="combo-hint">No matches</li>}
          {items.map((it, i) => (
            <li
              key={`${it.custom ? 'c:' : ''}${it.value}`}
              role="option"
              aria-selected={i === active}
              className={`${i === active ? 'active' : ''} ${it.empty ? 'empty' : ''} ${it.value === value && !it.empty ? 'selected' : ''}`}
              onMouseEnter={() => setActive(i)}
              onClick={(e) => {
                // preventDefault stops a wrapping <label> from re-clicking the input (which reopens the list)
                e.preventDefault();
                choose(it.value);
              }}
              title={it.label}
            >
              {it.label}
            </li>
          ))}
          {options.length > MAX_SHOWN && !query && <li className="combo-hint">Type to filter {options.length} values…</li>}
        </ul>
      )}
    </div>
  );
}
