import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Loader2, MoreHorizontal } from 'lucide-react';
import { Modal } from '../Modal';

export type AdminButtonVariant =
  | 'primary'
  | 'secondary'
  | 'warning'
  | 'danger'
  | 'dangerSolid'
  | 'quiet';

export interface AdminActionButtonProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  variant?: AdminButtonVariant;
  icon?: React.ReactNode;
  loading?: boolean;
  loadingLabel?: string;
  iconOnly?: boolean;
  disabledReason?: string;
  fullWidth?: boolean;
  children?: React.ReactNode;
}

const VARIANT_CLASS: Record<AdminButtonVariant, string> = {
  primary: 'admin-btn-primary',
  secondary: 'admin-btn-secondary',
  warning: 'admin-btn-warning',
  danger: 'admin-btn-danger',
  dangerSolid: 'admin-btn-danger-solid',
  quiet: 'admin-btn-quiet',
};

export function AdminActionButton({
  variant = 'secondary',
  icon,
  loading = false,
  loadingLabel,
  iconOnly = false,
  disabledReason,
  fullWidth = false,
  disabled,
  title,
  type = 'button',
  className = '',
  children,
  ...rest
}: AdminActionButtonProps) {
  const isDisabled = Boolean(disabled || loading);
  const resolvedTitle = isDisabled && disabledReason ? disabledReason : title;

  return (
    <button
      type={type}
      disabled={isDisabled}
      title={resolvedTitle}
      aria-busy={loading || undefined}
      className={`admin-btn ${VARIANT_CLASS[variant]} ${
        iconOnly ? 'admin-btn-icon' : ''
      } ${fullWidth ? 'w-full' : ''} ${className}`.trim()}
      {...rest}
    >
      {loading ? (
        <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
      ) : icon ? (
        <span className="inline-flex items-center justify-center shrink-0 [&>svg]:w-4 [&>svg]:h-4">
          {icon}
        </span>
      ) : null}
      {!iconOnly && (
        <span className="truncate">{loading && loadingLabel ? loadingLabel : children}</span>
      )}
    </button>
  );
}

export interface AdminRowActionItem {
  key: string;
  label: string;
  icon?: React.ReactNode;
  variant?: AdminButtonVariant;
  onClick: () => void;
  disabled?: boolean;
  disabledReason?: string;
  loading?: boolean;
  hidden?: boolean;
  testId?: string;
  ariaLabel?: string;
}

interface AdminActionRowProps {
  actions: AdminRowActionItem[];
  /** Max visible buttons before overflowing remaining into "আরো" menu (default 3) */
  maxVisible?: number;
  align?: 'end' | 'start';
  className?: string;
}

/**
 * Consistent row action group:
 * - Desktop: neatly grouped inline at row end (overflows into "আরো" menu if > maxVisible).
 * - Mobile (360px safe): tidy 2-column grid when 2–3 actions, or 2 primary + "আরো" menu when > 3.
 */
export function AdminActionRow({
  actions,
  maxVisible = 3,
  align = 'end',
  className = '',
}: AdminActionRowProps) {
  const visibleItems = actions.filter((a) => !a.hidden);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null);
  const triggerRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const computeMenuPosition = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const menuWidth = 224; // w-56
    const estimatedHeight = Math.min(320, (visibleItems.length - (maxVisible - 1)) * 46 + 16);
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < estimatedHeight + 16 && rect.top > estimatedHeight + 16;
    const top = openUp
      ? Math.max(8, rect.top - estimatedHeight - 6)
      : Math.min(window.innerHeight - estimatedHeight - 8, rect.bottom + 6);
    const preferredLeft = rect.right - menuWidth;
    const left = Math.max(8, Math.min(window.innerWidth - menuWidth - 8, preferredLeft));
    setMenuPos({ top, left });
  };

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current &&
        !triggerRef.current.contains(target) &&
        menuRef.current &&
        !menuRef.current.contains(target)
      ) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    const onScrollOrResize = () => setMenuOpen(false);
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [menuOpen]);

  if (visibleItems.length === 0) return null;

  const shouldOverflow = visibleItems.length > maxVisible;
  const directItems = shouldOverflow ? visibleItems.slice(0, maxVisible - 1) : visibleItems;
  const overflowItems = shouldOverflow ? visibleItems.slice(maxVisible - 1) : [];

  return (
    <div
      className={`admin-action-row ${
        align === 'end' ? 'sm:justify-end' : 'sm:justify-start'
      } ${className}`.trim()}
    >
      {directItems.map((item) => (
        <AdminActionButton
          key={item.key}
          variant={item.variant ?? 'secondary'}
          icon={item.icon}
          loading={item.loading}
          disabled={item.disabled}
          disabledReason={item.disabledReason}
          data-testid={item.testId}
          aria-label={item.ariaLabel ?? item.label}
          onClick={item.onClick}
        >
          {item.label}
        </AdminActionButton>
      ))}

      {shouldOverflow && (
        <div ref={triggerRef} className="relative">
          <AdminActionButton
            variant="secondary"
            icon={<MoreHorizontal className="w-4 h-4" />}
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            aria-label="আরো অপশন"
            onClick={() => {
              if (!menuOpen) {
                computeMenuPosition();
                setMenuOpen(true);
              } else {
                setMenuOpen(false);
              }
            }}
          >
            আরো
          </AdminActionButton>

          {menuOpen && menuPos && (
            <div
              ref={menuRef}
              role="menu"
              style={{ top: menuPos.top, left: menuPos.left }}
              className="admin-overflow-menu fixed w-56 max-w-[calc(100vw-16px)] z-50 rounded-xl p-1.5 shadow-xl"
            >
              {overflowItems.map((item) => {
                const isDanger = item.variant === 'danger' || item.variant === 'dangerSolid';
                const isWarning = item.variant === 'warning';
                return (
                  <button
                    key={item.key}
                    type="button"
                    role="menuitem"
                    disabled={item.disabled || item.loading}
                    title={item.disabled && item.disabledReason ? item.disabledReason : item.label}
                    data-testid={item.testId}
                    onClick={() => {
                      setMenuOpen(false);
                      item.onClick();
                    }}
                    className={`admin-overflow-item w-full min-h-[42px] px-3 py-2 rounded-lg text-left text-sm font-semibold flex items-center gap-2.5 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                      isDanger
                        ? 'admin-overflow-item-danger'
                        : isWarning
                          ? 'admin-overflow-item-warning'
                          : ''
                    }`}
                  >
                    {item.loading ? (
                      <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                    ) : item.icon ? (
                      <span className="shrink-0 [&>svg]:w-4 [&>svg]:h-4">{item.icon}</span>
                    ) : null}
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

interface AdminConfirmDialogProps {
  open: boolean;
  title: string;
  description: React.ReactNode;
  confirmLabel?: string;
  loadingLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'warning' | 'primary';
  loading?: boolean;
  confirmTestId?: string;
  onConfirm: () => void;
  onClose: () => void;
  children?: React.ReactNode;
}

export function AdminConfirmDialog({
  open,
  title,
  description,
  confirmLabel = 'নিশ্চিত করুন',
  loadingLabel,
  cancelLabel = 'বাতিল',
  tone = 'danger',
  loading = false,
  confirmTestId,
  onConfirm,
  onClose,
  children,
}: AdminConfirmDialogProps) {
  const iconBoxClass =
    tone === 'danger'
      ? 'icon-tile-rose'
      : tone === 'warning'
        ? 'icon-tile-marigold'
        : 'icon-tile-teal';

  const confirmVariant: AdminButtonVariant =
    tone === 'danger' ? 'dangerSolid' : tone === 'warning' ? 'warning' : 'primary';

  return (
    <Modal open={open} title={title} onClose={() => !loading && onClose()}>
      <div className="space-y-4">
        <div className="flex items-start gap-3">
          <div
            className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${iconBoxClass}`}
          >
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div className="text-sm text-[#1A2E2A] leading-relaxed min-w-0 flex-1">
            {description}
          </div>
        </div>

        {children}

        <div className="flex flex-wrap items-center justify-end gap-2.5 pt-3 border-t border-[#ECE5DA]">
          <AdminActionButton variant="quiet" disabled={loading} onClick={onClose}>
            {cancelLabel}
          </AdminActionButton>
          <AdminActionButton
            variant={confirmVariant}
            loading={loading}
            loadingLabel={loadingLabel}
            data-testid={confirmTestId}
            onClick={onConfirm}
          >
            {confirmLabel}
          </AdminActionButton>
        </div>
      </div>
    </Modal>
  );
}

interface AdminSwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  ariaLabel: string;
  label?: string;
  disabledReason?: string;
  testId?: string;
}

export function AdminSwitch({
  checked,
  onChange,
  disabled = false,
  ariaLabel,
  label,
  disabledReason,
  testId,
}: AdminSwitchProps) {
  return (
    <label
      className={`inline-flex items-center gap-2.5 select-none ${
        disabled ? 'opacity-55 cursor-not-allowed' : 'cursor-pointer'
      }`}
      title={disabled && disabledReason ? disabledReason : undefined}
    >
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={ariaLabel}
        data-testid={testId}
        disabled={disabled}
        onClick={() => !disabled && onChange(!checked)}
        className={`admin-switch ${checked ? 'admin-switch-on' : 'admin-switch-off'}`}
      >
        <span className="admin-switch-thumb" />
      </button>
      {label && <span className="text-sm font-semibold text-[#1A2E2A]">{label}</span>}
    </label>
  );
}

export interface AdminSegmentOption<T extends string> {
  value: T;
  label: string;
  icon?: React.ReactNode;
  badge?: number | string;
  testId?: string;
}

interface AdminSegmentedControlProps<T extends string> {
  options: AdminSegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel?: string;
  className?: string;
}

export function AdminSegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  className = '',
}: AdminSegmentedControlProps<T>) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={`admin-segmented ${className}`.trim()}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            data-testid={opt.testId}
            data-active={active ? 'true' : 'false'}
            onClick={() => onChange(opt.value)}
            className="admin-segmented-item"
          >
            {opt.icon && (
              <span className="inline-flex shrink-0 [&>svg]:w-4 [&>svg]:h-4">{opt.icon}</span>
            )}
            <span>{opt.label}</span>
            {opt.badge !== undefined && (
              <span className="admin-segmented-badge tabular-nums">{opt.badge}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
