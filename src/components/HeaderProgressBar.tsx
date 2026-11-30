import React, { useEffect, useState } from 'react';
import { useFirebase } from '../contexts/FirebaseContext';

/**
 * Ultra-slim GPU-composited indeterminate progress bar pinned flush to the top edge
 * of the header (`absolute inset-x-0 top-0 h-[3px]`) — 0px layout shift.
 * Appears automatically during Firestore fetch/sync operations so users feel reassured
 * whenever the network has a brief delay.
 */
export const HeaderProgressBar: React.FC = React.memo(() => {
  const { isOnline, isSyncing, profileLoading, autoSyncStatus } = useFirebase();
  const activeFetch =
    isOnline && (isSyncing || profileLoading || autoSyncStatus.state === 'syncing');

  const [visible, setVisible] = useState(activeFetch);

  useEffect(() => {
    if (activeFetch) {
      setVisible(true);
      return;
    }
    const timer = window.setTimeout(() => {
      setVisible(false);
    }, 320);
    return () => window.clearTimeout(timer);
  }, [activeFetch]);

  return (
    <div
      role="progressbar"
      aria-label="جاري تحديث البيانات من السحابة"
      aria-busy={activeFetch}
      aria-hidden={!visible}
      className={`pointer-events-none absolute inset-x-0 top-0 z-30 h-[3px] overflow-hidden bg-white/15 transition-opacity duration-300 ${
        visible ? 'opacity-100' : 'opacity-0'
      }`}
    >
      {visible && (
        <div className="taibah-header-progress-bar h-full w-2/5 rounded-full bg-gradient-to-l from-[#38BDF8] via-[#BAE6FD] to-[#FDE68A] shadow-[0_0_8px_rgba(147,197,253,0.8)]" />
      )}
    </div>
  );
});

HeaderProgressBar.displayName = 'HeaderProgressBar';
