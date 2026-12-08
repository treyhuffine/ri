'use client';
import { Card } from '@/components/system/card';

import { MessageSquare } from 'lucide-react';
import { Button } from '@/components/system/button';
import { openSettings } from '@/components/settings/settings-store';

/** Both Slack capabilities remain discoverable before and after account authorization. */
export function SlackConnectionOptions({ disabled = false }: { disabled?: boolean }) {
  return <Card as="section" padding="lg" aria-label="Slack connection options" className="space-y-3">
    <div className="space-y-1">
      <h3 className="font-medium">Talk to your agent in Slack</h3>
      <p className="text-muted-foreground">Mention your Ri agent in a channel or message it directly. Replies return to Slack, and the same conversation is saved in Ri.</p>
    </div>
    <Button
      disabled={disabled}
      onClick={() => openSettings('conversations')}
      variant="secondary"
      size="sm"
    ><MessageSquare size={14} /> Add your agent to Slack</Button>
    <p className="text-xs text-muted-foreground">{`The account connection below lets Ri search, read and send as you. One Slack app can support both, with separate permissions. You can connect either capability on its own.`}</p>
  </Card>;
}
