import type { ButtonHTMLAttributes, Ref } from 'react';
import { useRowKey } from '../app/rows';

export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'quiet';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  ref?: Ref<HTMLButtonElement>;
  /** Inside a list row (PANT-3644): the single key that presses this button while the row has the focus. */
  rowKey?: string;
}

export function Button({ variant = 'primary', type = 'button', className, rowKey, ...rest }: ButtonProps) {
  const classes = ['btn', `btn-${variant}`, className].filter(Boolean).join(' ');
  return <button type={type} className={classes} {...useRowKey(rowKey)} {...rest} />;
}
