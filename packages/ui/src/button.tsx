import type { ButtonHTMLAttributes } from 'react';

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'ghost' | 'outline';
};

const base =
  'inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 text-sm font-medium pointer-coarse:h-10 ' +
  'transition-[color,background-color,border-color,transform,box-shadow] duration-[var(--duration-ui)] ease-[var(--ease-out)] ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ' +
  'active:scale-[0.97] active:duration-[var(--duration-press)] ' +
  'disabled:pointer-events-none disabled:opacity-50';

const variants = {
  primary: 'bg-accent text-accent-fg hover:bg-accent/90',
  ghost: 'text-fg-muted hover:bg-surface-raised hover:text-fg',
  outline: 'border border-border text-fg hover:bg-surface-raised',
} as const;

export function Button({
  variant = 'primary',
  className = '',
  type = 'button',
  ...props
}: ButtonProps) {
  return <button type={type} className={`${base} ${variants[variant]} ${className}`} {...props} />;
}
