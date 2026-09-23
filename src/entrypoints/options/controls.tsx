import React, {
  useRef,
  useState,
  type ChangeEvent,
  type ComponentPropsWithoutRef,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { monoInputClass } from './styles';

/* -------------------------------------------------------------------------- */
/* Switch                                                                     */
/* -------------------------------------------------------------------------- */

export interface SwitchProps
  extends Omit<ComponentPropsWithoutRef<'input'>, 'type' | 'role'> {
  label?: ReactNode;
  description?: ReactNode;
  onCheckedChange?: (checked: boolean) => void;
}

export function Switch({
  id,
  name,
  checked,
  defaultChecked,
  disabled,
  onChange,
  onCheckedChange,
  label,
  description,
  children,
  className,
  ...rest
}: SwitchProps) {
  const isChecked = Boolean(checked);
  const [uncontrolledChecked, setUncontrolledChecked] = useState(Boolean(defaultChecked));
  const visualChecked = checked === undefined ? uncontrolledChecked : isChecked;
  const displayLabel = label ?? children;

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    onChange?.(event);
    const nextChecked = event?.target ? event.target.checked : Boolean(event);
    if (checked === undefined) setUncontrolledChecked(nextChecked);
    onCheckedChange?.(nextChecked);
  };

  return (
    <label
      className={`inline-flex items-start gap-2.5 select-none ${
        disabled ? 'cursor-not-allowed opacity-40' : 'cursor-pointer'
      } ${className ?? ''}`}
    >
      <span className="relative inline-flex items-center shrink-0 mt-[2px]">
        <input
          type="checkbox"
          role="switch"
          id={id}
          name={name}
          checked={checked}
          defaultChecked={defaultChecked}
          disabled={disabled}
          onChange={handleChange}
          aria-checked={visualChecked}
          className="peer sr-only"
          {...rest}
        />
        <span
          aria-hidden="true"
          className={`block h-[15px] w-[26px] rounded-[3px] transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-accent-soft ${
            visualChecked
              ? 'bg-[rgb(var(--vsub-accent-rgb)/0.5)]'
              : 'bg-[rgb(var(--vsub-accent-rgb)/0.14)]'
          }`}
        />
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute top-[2px] h-[11px] w-[11px] rounded-[2px] transition-all ${
            visualChecked ? 'left-[13px] bg-panel' : 'left-[2px] bg-fg-muted'
          }`}
        />
      </span>
      {displayLabel || description ? (
        <span className="min-w-0 block">
          {displayLabel ? (
            <span className="text-[13px] text-fg-body block">{displayLabel}</span>
          ) : null}
          {description ? (
            <span className="mt-0.5 text-[11.5px] leading-relaxed text-fg-subtle block">
              {description}
            </span>
          ) : null}
        </span>
      ) : null}
    </label>
  );
}

/* -------------------------------------------------------------------------- */
/* Field                                                                      */
/* -------------------------------------------------------------------------- */

export interface FieldProps {
  label: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
  htmlFor?: string;
  className?: string;
}

export function Field({
  label,
  hint,
  children,
  htmlFor,
  className,
}: FieldProps) {
  const child = React.Children.only(children);
  const inferredId = React.isValidElement<{ id?: string }>(child) ? child.props.id : undefined;
  return (
    <div className={`block ${className ?? ''}`}>
      <label htmlFor={htmlFor ?? inferredId} className="mb-1.5 block text-[12.5px] text-fg-body">{label}</label>
      {children}
      {hint ? (
        <span className="mt-1.5 block text-[11.5px] leading-relaxed text-fg-subtle">
          {hint}
        </span>
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* SecretInput                                                                */
/* -------------------------------------------------------------------------- */

export interface SecretInputProps
  extends Omit<ComponentPropsWithoutRef<'input'>, 'type'> {
  containerClassName?: string;
}

export function SecretInput({
  id,
  name,
  value,
  onChange,
  placeholder,
  disabled,
  className,
  containerClassName,
  ...rest
}: SecretInputProps) {
  const [visible, setVisible] = useState(false);

  return (
    <div className={`relative ${containerClassName ?? ''}`}>
      <input
        {...rest}
        type={visible ? 'text' : 'password'}
        id={id}
        name={name}
        value={value}
        onChange={onChange}
        placeholder={placeholder}
        disabled={disabled}
        className={`${className ?? monoInputClass} pr-9`}
      />
      <button
        type="button"
        disabled={disabled}
        aria-label={visible ? '隐藏密钥' : '显示密钥'}
        title={visible ? '隐藏密钥' : '显示密钥'}
        aria-pressed={visible}
        onClick={() => setVisible((prev) => !prev)}
        className="absolute right-1 top-1/2 -translate-y-1/2 flex h-7 w-7 items-center justify-center rounded-[3px] text-fg-subtle hover:text-fg hover:bg-accent-soft disabled:cursor-not-allowed disabled:opacity-40 transition-colors"
      >
        {visible ? (
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" />
            <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" />
            <path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61" />
            <line x1="2" y1="2" x2="22" y2="22" />
          </svg>
        ) : (
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        )}
      </button>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* SegmentedRadio                                                             */
/* -------------------------------------------------------------------------- */

export interface SegmentedRadioOption<T extends string = string> {
  value: T;
  label: ReactNode;
  ariaLabel?: string;
  className?: string;
}

export interface SegmentedRadioProps<T extends string = string> {
  options: Array<SegmentedRadioOption<T>>;
  value: T;
  onChange: (value: T) => void;
  id?: string;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  className?: string;
  disabled?: boolean;
}

export function SegmentedRadio<T extends string = string>({
  options,
  value,
  onChange,
  id,
  ariaLabel,
  ariaLabelledBy,
  className,
  disabled = false,
}: SegmentedRadioProps<T>) {
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const selectedIndex = options.findIndex((opt) => opt.value === value);
  const activeIndex = selectedIndex >= 0 ? selectedIndex : 0;

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (disabled || options.length === 0) return;

    let nextIndex = -1;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault();
      nextIndex = (index + 1) % options.length;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault();
      nextIndex = (index - 1 + options.length) % options.length;
    }

    if (nextIndex !== -1) {
      const nextOption = options[nextIndex];
      if (nextOption) {
        onChange(nextOption.value);
        itemRefs.current[nextIndex]?.focus?.();
      }
    }
  };

  return (
    <div
      role="radiogroup"
      id={id}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      className={`inline-flex rounded-[5px] border border-input bg-surface p-[3px] gap-[2px] ${
        className ?? ''
      }`}
    >
      {options.map((option, index) => {
        const isChecked = option.value === value;
        const tabIndex = isChecked || (selectedIndex === -1 && index === activeIndex) ? 0 : -1;

        return (
          <button
            key={option.value}
            ref={(el) => {
              itemRefs.current[index] = el;
            }}
            type="button"
            role="radio"
            aria-checked={isChecked}
            aria-label={option.ariaLabel}
            tabIndex={tabIndex}
            disabled={disabled}
            onClick={() => {
              if (!disabled && option.value !== value) {
                onChange(option.value);
              }
            }}
            onKeyDown={(e) => handleKeyDown(e, index)}
            className={`h-7 min-w-[52px] px-3 rounded-[3px] text-[12.5px] transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-40 ${
              isChecked
                ? 'bg-accent-soft-hover text-accent-text shadow-[inset_0_0_0_1px_rgb(var(--vsub-accent-rgb)/0.35)]'
                : 'bg-transparent text-fg-muted hover:text-fg-body hover:bg-accent-soft'
            } ${option.className ?? ''}`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* SectionTitle                                                               */
/* -------------------------------------------------------------------------- */

export interface SectionTitleProps {
  children: ReactNode;
  first?: boolean;
  id?: string;
  className?: string;
}

export function SectionTitle({
  children,
  first = false,
  id,
  className,
}: SectionTitleProps) {
  return (
    <h3
      id={id}
      className={`text-[12.5px] font-semibold text-fg-muted ${
        first ? 'mt-8' : 'mt-9'
      } mb-3.5 ${className ?? ''}`}
    >
      {children}
    </h3>
  );
}
