'use client';
import { MenuAction } from '@/components/system/menu-action';

import { CircleArrowUp } from 'lucide-react';
import { openSettings } from '@/components/settings/settings-store';
import { Tip } from '@/components/ui/tip';
import { useServiceStatus } from '@/hooks/use-service-status';
import { railUpdateNotice } from '@/lib/service/update-presentation';
import { RailIconButton } from './rail-icon-button';

/**
 * An update that is installed and waiting on running work (`ri update`, or an
 * automatic one waiting for quiet). The rail keeps a quiet row near Settings
 * even when the update card is postponed. It leads to Settings, Updates,
 * which has Update now and end them. It goes away when the Home switches.
 */
export function RailUpdateRow({ collapsed }: { collapsed: boolean }) {
  // ServiceConnection keeps this entry current, so the interval is a fallback.
  const { data } = useServiceStatus(60_000);
  const detail = data ? railUpdateNotice({ canUseUpdates: data.canUseUpdates, update: 'update' in data ? data.update : undefined }) : null;
  if (!detail) return null;
  const open = () => openSettings('updates');
  if (collapsed) return <RailIconButton icon={CircleArrowUp} label={`Update ready. ${detail}`} onClick={open} />;
  return (
    <Tip label={detail} onlyWhenTextHidden>
      <MenuAction density="compact"
        type="button"
        onClick={open}
        className="flex min-w-0 items-center gap-2 text-left"
      >
        <CircleArrowUp size={14} className="shrink-0 text-primary" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[12px] font-medium text-foreground">Update ready</span>
          <span className="block truncate text-[10.5px] text-muted-foreground">{detail}</span>
        </span>
      </MenuAction>
    </Tip>
  );
}
