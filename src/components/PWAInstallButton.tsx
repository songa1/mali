import React, { useState } from 'react';
import { Check, Download, Share } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC<{ variant?: 'compact' | 'card' }> = ({ variant = 'card' }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    return (
      <div className="flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-400">
        <Check className="w-4 h-4 shrink-0" />
        <span>Installed on this device</span>
      </div>
    );
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className={
          variant === 'compact'
            ? 'min-h-[44px] inline-flex items-center gap-2 rounded-xl bg-[#0D7A5F] px-4 py-2 text-xs font-medium text-white hover:bg-[#0A634D] transition-colors whitespace-nowrap shrink-0'
            : 'w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#0D7A5F] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#0A634D] transition-colors'
        }
      >
        <Download className="w-4 h-4 shrink-0" />
        Install Mali
      </button>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setShowGuide(true)}
        className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors"
      >
        <Download className="w-4 h-4 shrink-0" />
        {isIOS ? 'Install on iPhone / iPad' : 'Install app'}
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setShowGuide(false)}
        >
          <div
            className="w-full max-w-sm rounded-2xl bg-white dark:bg-[#131922] border border-slate-200 dark:border-slate-800 p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">Install Mali</h3>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              {isIOS ? (
                <>
                  1. Tap <Share className="inline w-4 h-4 mx-0.5" /> <strong>Share</strong> in Safari.
                  <br />
                  2. Tap <strong>Add to Home Screen</strong>.
                </>
              ) : (
                <>
                  Open your browser menu and choose <strong>Install app</strong> or{' '}
                  <strong>Add to Home screen</strong> for offline access.
                </>
              )}
            </p>
            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="mt-5 w-full min-h-[44px] rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-sm font-medium"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </>
  );
};
