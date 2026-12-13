import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bell, Check, CheckCheck, Loader2 } from 'lucide-react';
import type { NotificationItem } from '@shared/schemas';
import { markAllNotificationsRead, markNotificationRead } from '../lib/maliData';
import { BottomSheet } from './BottomSheet';

interface NotificationsSheetProps {
  open: boolean;
  onClose: () => void;
  uid: string;
  notifications: NotificationItem[];
}

export const NotificationsSheet: React.FC<NotificationsSheetProps> = ({
  open,
  onClose,
  uid,
  notifications,
}) => {
  const navigate = useNavigate();
  const [markingId, setMarkingId] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);

  const unreadCount = notifications.filter((n) => !n.read).length;

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="Alerts"
      footer={
        unreadCount > 0 ? (
          <button
            type="button"
            disabled={markingAll}
            onClick={async () => {
              if (markingAll) return;
              setMarkingAll(true);
              try {
                await markAllNotificationsRead(uid, notifications);
              } finally {
                setMarkingAll(false);
              }
            }}
            className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-50"
          >
            {markingAll ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCheck className="w-4 h-4 text-[#0D7A5F]" />}
            {markingAll ? 'Marking all read...' : `Mark all read (${unreadCount})`}
          </button>
        ) : undefined
      }
    >
      {notifications.length === 0 ? (
        <div className="py-10 text-center text-xs text-slate-500 flex flex-col items-center gap-2">
          <Bell className="w-6 h-6 text-slate-300" />
          <span>No alerts yet.</span>
        </div>
      ) : (
        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {notifications.map((n) => (
            <button
              key={n.id}
              type="button"
              disabled={markingId === n.id || markingAll}
              onClick={async () => {
                if (!n.read) {
                  setMarkingId(n.id);
                  try {
                    await markNotificationRead(uid, n.id);
                  } finally {
                    setMarkingId(null);
                  }
                }
                onClose();
                if (n.actionRoute) navigate(n.actionRoute);
              }}
              className="w-full text-left py-3 flex items-start justify-between gap-3 disabled:opacity-60"
            >
              <div>
                <div className={`text-sm ${n.read ? 'text-slate-600 dark:text-slate-400' : 'font-semibold text-slate-900 dark:text-slate-100'}`}>
                  {n.title}
                </div>
                <div className="text-xs text-slate-500 mt-0.5">{n.body}</div>
              </div>
              {markingId === n.id ? (
                <Loader2 className="w-4 h-4 text-[#0D7A5F] animate-spin shrink-0 mt-0.5" />
              ) : (
                !n.read && <Check className="w-4 h-4 text-[#0D7A5F] shrink-0 mt-0.5" />
              )}
            </button>
          ))}
        </div>
      )}
    </BottomSheet>
  );
};
