import React from 'react';
import { useNavigate } from 'react-router-dom';
import { Bell, Check } from 'lucide-react';
import type { NotificationItem } from '@shared/schemas';
import { markNotificationRead } from '../lib/maliData';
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

  return (
    <BottomSheet open={open} onClose={onClose} title="Alerts">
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
              onClick={async () => {
                if (!n.read) await markNotificationRead(uid, n.id);
                onClose();
                if (n.actionRoute) navigate(n.actionRoute);
              }}
              className="w-full text-left py-3 flex items-start justify-between gap-3"
            >
              <div>
                <div className={`text-sm ${n.read ? 'text-slate-600 dark:text-slate-400' : 'font-semibold text-slate-900 dark:text-slate-100'}`}>
                  {n.title}
                </div>
                <div className="text-xs text-slate-500 mt-0.5">{n.body}</div>
              </div>
              {!n.read && <Check className="w-4 h-4 text-[#0D7A5F] shrink-0 mt-0.5" />}
            </button>
          ))}
        </div>
      )}
    </BottomSheet>
  );
};
