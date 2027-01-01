'use client';
import { OverlaySurface } from '@/components/system/overlay';
import { MenuAction } from '@/components/system/menu-action';

import { IconButton } from '@/components/system/icon-button';

import { Button } from '@/components/system/button';
import { ButtonGroup } from '@/components/system/button-group';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ChevronDown,
  Folder,
  Terminal,
  Code,
  Copy,
  Check,
  Loader2,
  Info,
} from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/system/menu';
import { type OpenTarget, type InstalledApp } from '@/lib/api/fs';
import { useEditorPreference } from '@/lib/client/editor-preference';
import { useOpener } from '@/hooks/use-opener';
import type { FolderSource } from '@/lib/folders/source';
import { isEditorTarget } from '@/lib/fs/known-apps';

import { Tip } from '@/components/ui/tip';

interface OpenWorktreeButtonProps {
  /** Absolute path of the worktree to open. Component is a no-op when null. */
  path: string | null;
  /**
   * Whose folder it is, which says which device it's on (P3.5). Without
   * one the folder is taken to be the home's.
   */
  source?: FolderSource | null;
}

/** localStorage key for the user's last-used target — drives the main button. */
const LAST_TARGET_KEY = 'ri.openWorktree.lastTarget';

/**
 * Lucide fallback icon for a given target. Used when the server can't
 * extract a real `.app` icon (non-macOS, or the bundle didn't yield
 * one). Sized to 14px to read at the same metrics as a 64×64 PNG
 * scaled to ~16px.
 */
function FallbackIcon({ target }: { target: OpenTarget }) {
  const iconClass = 'text-muted-foreground';
  switch (target) {
    case 'finder':
      return <Folder size={14} className={iconClass} />;
    case 'terminal':
    case 'iterm':
      return <Terminal size={14} className={iconClass} />;
    default:
      return <Code size={14} className={iconClass} />;
  }
}

/**
 * Renders an app icon: real `.app` icon when the server gave us one,
 * lucide fallback otherwise. Constant 16×16 box so menu items align
 * regardless of icon source.
 */
function AppIcon({ app }: { app: { target: OpenTarget; iconDataUrl: string | null } }) {
  if (app.iconDataUrl) {
    return (
      <img
        src={app.iconDataUrl}
        alt=""
        className="w-4 h-4 object-contain"
        draggable={false}
      />
    );
  }
  return (
    <span className="w-4 h-4 flex items-center justify-center">
      <FallbackIcon target={app.target} />
    </span>
  );
}

/**
 * Read the last-used target from localStorage. Returns null on SSR (no
 * window) or when the stored value isn't one of the apps we currently
 * see installed (handles the user uninstalling an app between sessions).
 */
function readLastTarget(installed: InstalledApp[]): OpenTarget | null {
  if (typeof window === 'undefined') return null;
  try {
    const stored = window.localStorage.getItem(LAST_TARGET_KEY) as OpenTarget | null;
    if (!stored) return null;
    return installed.some((a) => a.target === stored) ? stored : null;
  } catch {
    return null;
  }
}

function writeLastTarget(target: OpenTarget): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LAST_TARGET_KEY, target);
  } catch {
    // localStorage can throw in private mode — non-fatal, the button
    // just won't remember next time.
  }
}

/**
 * Split-button: the main click runs the user's preferred open target
 * (defaults to Reveal in Finder for first-time users; remembers the
 * last-used target after that). The chevron drops a menu of every
 * installed editor/terminal plus Copy path.
 *
 * Apps shown in the menu are detected server-side: macOS scans
 * `/Applications` for known `.app` bundles (and extracts each app's
 * real icon from the bundle), Linux/Windows probe the CLI command via
 * `which`/`where`. Apps that aren't installed don't appear.
 */
export function OpenWorktreeButton({ path, source = null }: OpenWorktreeButtonProps) {
  const [busy, setBusy] = useState<OpenTarget | 'copy' | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [primaryTarget, setPrimaryTarget] = useState<OpenTarget>('finder');
  // Where the files are and whether this browser can open them (P3.5): the
  // home's own browser for files at home, a browser linked to another
  // device for files there. Anywhere else it's Copy path.
  const { opener, filesOn } = useOpener(source, path);
  const isRemote = !opener;
  // Shared editor preference (settings + file-viewer use the same). The
  // split-button seeds its primary from it and writes it back when the user
  // opens with an editor, so the two surfaces never disagree.
  const { choice, setChoice } = useEditorPreference();

  const { data: installedData } = useQuery({
    queryKey: opener?.appsKey ?? ['fs', 'installed-apps', 'none'],
    queryFn: () => opener!.apps(),
    staleTime: 5 * 60_000, // App install changes are rare.
    // No point detecting installed apps when we can't run them anyway.
    enabled: !isRemote,
  });
  const installed = useMemo(() => installedData?.apps ?? [], [installedData]);

  // Once we know what's installed, hydrate the primary target from
  // localStorage. Falls back to 'finder' (always present).
  useEffect(() => {
    if (!installed.length) return;
    const last = readLastTarget(installed);
    if (last) {
      setPrimaryTarget(last);
      return;
    }
    // No prior choice yet — seed from the shared editor preference when that
    // editor is installed, so Settings and this button agree out of the box.
    if (choice !== 'custom' && installed.some((a) => a.target === choice)) {
      setPrimaryTarget(choice);
    }
  }, [installed, choice]);

  const open = useCallback(
    async (target: OpenTarget, opts: { remember?: boolean } = { remember: true }) => {
      if (!path || !opener) return;
      setError(null);
      setBusy(target);
      try {
        const res = await opener.open(path, target);
        if (!res.ok) {
          const reasonMsg =
            res.reason === 'not_installed'
              ? "App isn't installed or its CLI command isn't on PATH"
              : res.reason === 'unsupported'
                ? 'Not supported on this platform'
                : res.message ?? 'Failed to open';
          setError(reasonMsg);
          setTimeout(() => setError(null), 3500);
          return;
        }
        if (opts.remember !== false) {
          writeLastTarget(target);
          setPrimaryTarget(target);
          // Sync the shared editor preference when opening with an editor
          // (Finder/Terminal stay button-local via writeLastTarget).
          if (isEditorTarget(target)) setChoice(target);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        setTimeout(() => setError(null), 3500);
      } finally {
        setBusy(null);
      }
    },
    [opener, path, setChoice],
  );

  const copyPath = useCallback(() => {
    if (!path) return;
    setError(null);
    setBusy('copy');
    navigator.clipboard
      .writeText(path)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setBusy(null));
  }, [path]);

  if (!path) return null;

  // Remote browser → server: spawn would run on the wrong machine, so
  // we hide every "open in app" action and surface only Copy path with
  // a hint pointing the user at the host. Same shape as the local
  // split button so the header layout doesn't shift.
  if (isRemote) {
    return (
      <div className="relative inline-flex items-center gap-1.5">
        <Button
          type="button"
          onClick={copyPath}
          disabled={busy === 'copy'}
          variant="secondary"
          size="sm"
          className="flex items-center gap-1.5"
        >
          {busy === 'copy' ? (
            <Loader2 size={12} className="animate-spin" />
          ) : copied ? (
            <Check size={12} />
          ) : (
            <Copy size={12} />
          )}
          {copied ? 'Copied' : 'Copy path'}
        </Button>
        <Tip
          label={
            filesOn
              ? `The files are on ${filesOn}. Open them from a browser on ${filesOn} to launch apps there.`
              : "You're viewing this from a remote browser. Open this URL on the host machine to launch apps there."
          }
        >
          <span
            className="flex items-center text-muted-foreground/60 hover:text-muted-foreground transition-colors cursor-help"
            aria-label="Remote viewer notice"
          >
            <Info size={12} />
          </span>
        </Tip>
      </div>
    );
  }

  const primaryApp = installed.find((a) => a.target === primaryTarget);
  const primaryLabel = primaryApp?.label ?? 'Open';
  const isBusyPrimary = busy === primaryTarget;

  return (
    <ButtonGroup variant="joined" className="relative">
      <Tip label={primaryLabel} onlyWhenTextHidden>
        <Button type="button" onClick={() => open(primaryTarget)} disabled={isBusyPrimary} size="sm" variant="secondary">
          {isBusyPrimary ? (
            <Loader2 size={12} className="animate-spin" />
          ) : primaryApp ? (
            <AppIcon app={primaryApp} />
          ) : (
            <FallbackIcon target={primaryTarget} />
          )}
          <span className="truncate max-w-[120px]">{shortLabel(primaryLabel)}</span>
        </Button>
      </Tip>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton type="button" label="More open options" size="sm" variant="ghost"><ChevronDown /></IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-[220px] w-auto">
          {installed.map((app) => (
            <MenuAction kind="menu"
              key={app.target}
              onClick={() => open(app.target)}
              disabled={busy === app.target}

            >
              <AppIcon app={app} />
              <span className="flex-1">{app.label}</span>
              {busy === app.target && <Loader2 size={11} className="animate-spin opacity-70" />}
              {primaryTarget === app.target && (
                <Check size={11} className="opacity-50" />
              )}
            </MenuAction>
          ))}
          <DropdownMenuSeparator />
          <MenuAction kind="menu" onClick={copyPath} >
            {copied ? <Check size={13} /> : <Copy size={13} />}
            <span className="flex-1">{copied ? 'Copied!' : 'Copy path'}</span>
          </MenuAction>
        </DropdownMenuContent>
      </DropdownMenu>

      {error && (
        <OverlaySurface kind="popover" padding="sm" tone="error" className="absolute right-0 top-full mt-1 z-50 whitespace-nowrap">
          {error}
        </OverlaySurface>
      )}
    </ButtonGroup>
  );
}

/**
 * Trim the menu label to a short button form: "Open in VS Code" → "VS
 * Code", "Reveal in Finder" → "Finder". Keeps the main button compact
 * without losing the recognizable app name.
 */
function shortLabel(label: string): string {
  return label
    .replace(/^Open in\s+/i, '')
    .replace(/^Reveal in\s+/i, '');
}
