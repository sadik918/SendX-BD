import React, { useEffect } from 'react';
import { X } from 'lucide-react';
import { usePreferences } from './PreferencesContext';

interface ModalProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  maxWidthClass?: string;
}

export function Modal({
  open,
  title,
  onClose,
  children,
  maxWidthClass = 'max-w-md',
}: ModalProps) {
  const { tr } = usePreferences();

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#10231F]/45 dark:bg-[#04110E]/70 backdrop-blur-[2px] p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-dialog-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`w-full ${maxWidthClass} bg-white dark:!bg-[#1A3B35] border border-[#E6DDD0] dark:border-[#24544B] rounded-t-[20px] sm:rounded-[16px] shadow-[0_20px_50px_-10px_rgba(14,107,92,0.22)] dark:shadow-[0_24px_60px_-10px_rgba(0,0,0,0.65)] max-h-[90vh] flex flex-col overflow-hidden`}
      >
        <div className="card-header-ivory flex items-center justify-between gap-4 px-5 py-4">
          <h2
            id="modal-dialog-title"
            className="text-lg font-bold text-[#1A2E2A] leading-snug"
          >
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={tr('বন্ধ করুন', 'Close')}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[#5C6B66] hover:bg-white/80 dark:hover:!bg-[#234D45] hover:text-[#1A2E2A] transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-5 overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}
