import type { JSX } from 'preact';
import { useEffect, useId, useState } from 'preact/hooks';
import { Icon } from './icons';

type Option<T extends string> = { value: T; label: string; icon?: 'code' | 'sparkle' };

export function SummarySelect<T extends string>({ label, value, options, disabled, onChange }:
  { label: string; value: T; options: readonly Option<T>[]; disabled: boolean; onChange: (value: T) => void }) {
  const id = useId();
  const [active, setActive] = useState<number | null>(null);
  const selected = options.findIndex(option => option.value === value);
  const current = options[selected];
  const expanded = !disabled && active !== null;

  useEffect(() => {
    if (expanded) document.getElementById(`${id}-option-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [active, expanded, id]);

  function choose(index: number) {
    onChange(options[index].value);
    setActive(null);
  }

  function onKeyDown(event: JSX.TargetedKeyboardEvent<HTMLButtonElement>) {
    switch (event.key) {
      case 'ArrowDown':
        setActive(index => index === null ? selected : Math.min(index + 1, options.length - 1));
        break;
      case 'ArrowUp':
        setActive(index => index === null ? selected : Math.max(index - 1, 0));
        break;
      case 'Home':
        setActive(0);
        break;
      case 'End':
        setActive(options.length - 1);
        break;
      case 'Enter':
      case ' ':
        if (active === null) return;
        choose(active);
        break;
      case 'Escape':
        if (active === null) return;
        event.stopPropagation();
        setActive(null);
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  return <div class="summary-select">
    <span class="summary-select-label" id={`${id}-label`}>{label}</span>
    <button type="button" class="summary-select-trigger" role="combobox" aria-labelledby={`${id}-label`}
      aria-expanded={expanded} aria-controls={`${id}-list`} disabled={disabled}
      aria-activedescendant={expanded ? `${id}-option-${active}` : undefined}
      onClick={event => {
        event.currentTarget.focus();
        setActive(expanded ? null : selected);
      }} onBlur={() => setActive(null)} onKeyDown={onKeyDown}>
      {current.icon && <Icon name={current.icon} size={16} />}
      <span>{current.label}</span>
      <Icon class="summary-select-chevron" name="down" size={15} />
    </button>
    <ul id={`${id}-list`} class="summary-select-list" role="listbox" aria-labelledby={`${id}-label`} hidden={!expanded}>
      {options.map((option, index) => <li key={option.value} id={`${id}-option-${index}`} role="option"
        aria-selected={index === selected} class={active === index ? 'active' : undefined}
        onMouseDown={event => event.preventDefault()} onClick={() => choose(index)}>
        {option.icon && <Icon name={option.icon} size={16} />}
        <span>{option.label}</span>
        {index === selected && <Icon name="check" size={15} />}
      </li>)}
    </ul>
  </div>;
}
