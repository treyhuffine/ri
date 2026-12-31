import { INTEGRATION_LABELS } from '@/constants/integrations';
import {
  User,
  SlidersHorizontal,
  Cpu,
  Mic,
  LayoutGrid,
  Cable,
  MessagesSquare,
  Bell,
  MonitorSmartphone,
  Laptop,
  Globe,
  Chrome,
  ListChecks,
  Download,
  FileInput,
  HeartPulse,
  Users,
  Search,
  DatabaseBackup,
  type LucideIcon,
} from 'lucide-react';
import { APP_NAME } from '@/constants/app';

/**
 * Single source of truth for the unified settings modal.
 *
 * The nav, the modal header (title + description), and the deep-link
 * `?settings=<id>` param all derive from this one array — so a section's
 * label/description can only be defined in one place. This is what keeps the
 * old "every sheet titled something slightly different" drift from coming back.
 */
export type SectionId =
  | 'get-started'
  | 'profile'
  | 'general'
  | 'heartbeat'
  | 'models'
  | 'voice'
  | 'search'
  | 'browser'
  | 'plugins'
  | 'notifications'
  | 'external-ai'
  | 'conversations'
  | 'devices'
  | 'teams'
  | 'imports'
  | 'remote-preview'
  | 'backups'
  | 'updates'
  | 'this-computer';

export interface SettingsSectionDef {
  /** Stable id — used for nav state, the content router, and the URL param. */
  id: SectionId;
  /** Short nav label. */
  label: string;
  icon: LucideIcon;
  /** Header shown above the pane. */
  title: string;
  /** One-line header subtitle. */
  description: string;
  keywords?: string;
  /** Optional pill rendered next to the nav label (e.g. "Soon"). */
  badge?: string;
}

export const SECTIONS: readonly SettingsSectionDef[] = [
  {
    id: 'profile',
    label: 'Profile',
    icon: User,
    title: 'Profile',
    description: 'The context the agent uses to personalize how it works with you.',
  },
  {
    id: 'devices',
    label: 'Devices',
    icon: MonitorSmartphone,
    title: 'Devices',
    description: 'Remote access URL, paired devices, and host-machine settings.',
  },
  {
    // Teams this Ri works with (docs/homes-spec.md §3.1, §9.3).
    id: 'teams',
    label: 'Teams',
    icon: Users,
    title: 'Teams',
    description: 'Shared work with other people. Your personal work stays private.',
  },
  { id: 'conversations', label: 'Slack & Buzz', icon: MessagesSquare, title: 'Slack and Buzz conversations', description: 'Add your Ri agents to Slack or Buzz for two-way conversations.' },
  {
    id: 'general',
    label: 'General',
    icon: SlidersHorizontal,
    title: 'General',
    description: 'Theme, timezone, working hours, and display preferences.',
    keywords: 'home three tabs board coordinator interface own version custom frontend',
  },
  {
    id: 'heartbeat',
    label: 'Heartbeat',
    icon: HeartPulse,
    title: 'Heartbeat',
    description: 'A regular check-in on your work, following your instructions.',
  },
  {
    // Apps: everything agents can be extended with, connected services,
    // skills and custom servers (docs/skills.md, docs/integrations-naming.md).
    // The id stays `plugins`, the section's name until 2026-12-08, so saved
    // links keep working, and `?settings=connectors` from before that still
    // maps here through `sectionFromParam`. The description names what other
    // AI tools call these, so searching Settings for either finds it.
    id: 'plugins',
    label: INTEGRATION_LABELS.plural,
    icon: LayoutGrid,
    title: INTEGRATION_LABELS.plural,
    description: `${INTEGRATION_LABELS.plural} connect your accounts and services, what other AI tools call plugins or connectors. Skills teach your agents. MCP servers add custom tools.`,
  },
  {
    id: 'models',
    label: 'Models',
    icon: Cpu,
    title: 'AI & Models',
    description: 'Default provider and model, and usage.',
  },
  {
    id: 'voice',
    label: 'Voice',
    icon: Mic,
    title: 'Voice',
    description: 'Speech-to-text model and whether voice transcriptions send automatically.',
  },
  {
    id: 'search',
    label: 'Search',
    icon: Search,
    title: 'Search',
    description: 'How Ri finds your tasks, notes and captures by what they mean, and which model indexes them.',
  },
  {
    id: 'browser',
    label: 'Browser',
    icon: Chrome,
    title: 'Agent browser',
    description: 'Let the agent read and act on web pages using sites you sign into once.',
  },
  {
    id: 'imports',
    label: 'Imports',
    icon: FileInput,
    title: 'Import agent history',
    description: 'Bring local projects and chats from Claude Code and Codex into Ri.',
  },
  {
    // Outside agents (Claude Code, Codex, ChatGPT...) using Ri's MCP server
    // (docs/external-ai.md). Named for the direction, Ri going into other
    // agents, so it reads as neither adding one of Ri's own agents nor an MCP
    // server for Ri (those are Plugins). The id predates the name and stays,
    // since links carry it.
    id: 'external-ai',
    label: `${APP_NAME} in other agents`,
    icon: Cable,
    title: `Use ${APP_NAME} in other agents through MCP`,
    description: `Add ${APP_NAME}’s MCP server to Claude Code, Codex, ChatGPT and other agents so they can read and update your tasks, notes and deck.`,
  },
  {
    id: 'notifications',
    label: 'Notifications',
    icon: Bell,
    title: 'Notifications',
    description: 'Delivery channels, event routing, and scheduled digests.',
  },
  {
    id: 'remote-preview',
    label: 'Remote Preview',
    icon: Globe,
    title: 'Remote Preview',
    description: 'How execution previews open on your phone and other devices.',
  },
  {
    // Nightly backups and where they go (docs/backups.md).
    id: 'backups',
    label: 'Backups',
    icon: DatabaseBackup,
    title: 'Backups',
    description: `${APP_NAME} saves a copy of everything every night. Send it somewhere other than this computer so a dead disk doesn't take your Home with it.`,
  },
  { id: 'updates', label: 'Updates', icon: Download, title: 'Updates', description: 'How Ri keeps itself up to date.' },
  { id: 'this-computer', label: 'This computer', icon: Laptop, title: 'This computer', description: 'Local agents, desktop preferences, startup, and updates for this computer.' },
];

export const DEFAULT_SECTION: SectionId = 'profile';

/**
 * The "Get started" section is conditional (only shown while setup is
 * incomplete) and rendered specially in the nav, so it lives outside SECTIONS.
 * It still needs a def for the modal header + deep-link validation.
 */
export const GET_STARTED_SECTION: SettingsSectionDef = {
  id: 'get-started',
  label: 'Get started',
  icon: ListChecks,
  title: 'Get started',
  description: `A few quick steps to get the most out of ${APP_NAME}.`,
};

const ALL_SECTIONS: readonly SettingsSectionDef[] = [GET_STARTED_SECTION, ...SECTIONS];

export function getSection(id: SectionId): SettingsSectionDef {
  return ALL_SECTIONS.find((s) => s.id === id) ?? SECTIONS[0];
}

export function isSectionId(value: string | null | undefined): value is SectionId {
  return !!value && ALL_SECTIONS.some((s) => s.id === value);
}

/**
 * Old section ids that links (an OAuth return, a bookmark) may still carry.
 * Keys are values from saved links, so they keep their old spelling through
 * any rename (docs/integrations-naming.md).
 */
const SECTION_ALIASES: Readonly<Record<string, SectionId>> = { connectors: 'plugins' };

/** The section a `?settings=` value names, following renamed ids. */
export function sectionFromParam(value: string | null | undefined): SectionId | null {
  if (isSectionId(value)) return value;
  return (value && SECTION_ALIASES[value]) || null;
}
