import { GitPullRequest, Globe, Layers, SquareTerminal, Users } from 'lucide-react';
import type { MorePanelTab, PanelTab } from '@/types/dashboard';

// Chat leads: it's the coordinator, the front door to everything else. The
// home opens with it on the left and the deck on the right (dashboard-context
// DEFAULT_PANEL_*_TAB).
export const CORE_TABS: { id: PanelTab; label: string }[] = [
  { id: 'chat', label: 'Chat' },
  { id: 'deck', label: 'Deck' },
  { id: 'stream', label: 'Stream' },
  { id: 'tasks', label: 'Tasks' },
  { id: 'notes', label: 'Notes' },
];

export const MORE_TABS: { id: MorePanelTab; label: string; icon: typeof Users }[] = [
  { id: 'review', label: 'Code review', icon: GitPullRequest },
  { id: 'areas', label: 'Areas', icon: Layers },
  { id: 'people', label: 'Contacts', icon: Users },
  // Shells on the box the home runs on, opening in its home folder.
  { id: 'terminal', label: 'Terminal', icon: SquareTerminal },
  { id: 'browser', label: 'Browser', icon: Globe },
];
