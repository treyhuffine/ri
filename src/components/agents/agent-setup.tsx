'use client';
import { Card } from '@/components/system/card';
import { Callout } from '@/components/system/callout';

import { Field as SystemField } from '@/components/system/field';
import { NativeSelect } from '@/components/system/native-select';
import { TextArea } from '@/components/system/text-area';

import { Button } from '@/components/system/button';
import { IconButton } from '@/components/system/icon-button';
import { ProfileNameDialog } from '@/components/browser/profile-name-dialog';
import { EmojiPicker } from '@/components/shared/emoji-picker';
import { useConfirm } from '@/components/system/confirm-dialog';
import { Switch } from '@/components/ui/switch';
import { FilesToCopySection } from '@/components/workspaces/files-to-copy-section';
import { INTEGRATION_LABELS } from '@/constants/integrations';
import { WorkspaceIntegrationsSection } from '@/components/workspaces/workspace-integrations-section';
import { WorkspaceAppsSection } from '@/components/workspaces/workspace-apps-section';
import { WorktreeScriptsSection } from '@/components/workspaces/worktree-scripts-section';
import { useWorkNavigation } from '@/contexts/work-context';
import type { Attachment, UpdateWorkspaceInput, WorkspaceRecord } from '@/db/types';
import { useAreas } from '@/hooks/use-areas';
import { useBrowsers } from '@/hooks/use-browser-profiles';
import { useDevices } from '@/hooks/use-devices';
import { useArchiveWorkspace, useUpdateWorkspace } from '@/hooks/use-workspaces';
import { uploadAttachment } from '@/lib/attachments/client';
import { apiErrorText } from '@/lib/api/client';
import { trpc, trpcClient } from '@/lib/trpc/client';
import { cn } from '@/lib/utils';
import type { GhStatus } from '@/lib/workspaces/gh';
import { useQuery } from '@tanstack/react-query';
import { Archive, ImagePlus, Loader2, SmilePlus, Trash2 } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { AgentFoldersSection } from './agent-folders';
import { AgentSkillsSection } from './agent-skills-section';
import { ReviewerSelection } from '@/components/chat-ui/handoffs/reviewer-selection';
import { useResultCapabilities } from '@/hooks/use-results';
import type { ReviewerOverrides } from '@/lib/api/results';
import { WORK_RESULT_GUIDANCE_MAX } from '@/lib/instructions/preferences';
import { useAgentConfigurationScope } from '@/components/workspaces/agent-placement-controls';

/** Caps enforced by the query layer (`WORKSPACE_PURPOSE_MAX`, `WORKSPACE_INSTRUCTIONS_MAX`). */
const PURPOSE_MAX = 500;
const INSTRUCTIONS_MAX = 20_000;

/** The choice that makes one. No profile has this id. */
const NEW_PROFILE = 'new';

/** The fields the Save button writes. Skills, integrations and folders save themselves. */
interface SetupForm {
  name: string;
  emoji: string | null;
  attachment: Attachment | null;
  areaId: string;
  purpose: string;
  instructions: string;
  workResultGuidance: string;
  reviewBeforeHandoff: WorkspaceRecord['reviewBeforeHandoff'];
  reviewDefaults: WorkspaceRecord['reviewDefaults'];
  browserEnabled: boolean;
  /** Null is the person's own browser. */
  browserProfileId: string | null;
  baseBranch: string;
  worktreeRoot: string;
  skipLiveConfirm: boolean;
  setupCommand: string;
  startCommand: string;
  teardownCommand: string;
  filesToCopy: string[];
}

function formFromWorkspace(ws: WorkspaceRecord): SetupForm {
  return {
    name: ws.name,
    emoji: ws.emoji ?? null,
    attachment: ws.attachments?.[0] ?? null,
    areaId: ws.areaId ?? '',
    purpose: ws.purpose ?? '',
    instructions: ws.instructions ?? '',
    workResultGuidance: ws.workResultGuidance ?? '',
    reviewBeforeHandoff: ws.reviewBeforeHandoff,
    reviewDefaults: ws.reviewDefaults,
    browserEnabled: ws.browserEnabled ?? true,
    browserProfileId: ws.browserProfileId ?? null,
    baseBranch: ws.baseBranch ?? '',
    worktreeRoot: ws.worktreeRoot ?? '',
    skipLiveConfirm: ws.skipLiveConfirm ?? false,
    setupCommand: ws.setupCommand ?? '',
    startCommand: ws.startCommand ?? '',
    teardownCommand: ws.teardownCommand ?? '',
    filesToCopy: ws.filesToCopy ?? [],
  };
}

/**
 * Only the fields that changed. Instructions, the browser switch and the
 * folder recycle the agent's live sessions when they arrive, so a save must
 * never resend one it didn't touch.
 */
function patchFrom(form: SetupForm, ws: WorkspaceRecord): Omit<UpdateWorkspaceInput, 'id'> {
  const base = formFromWorkspace(ws);
  const text = (v: string) => v.trim() || null;
  const patch: Omit<UpdateWorkspaceInput, 'id'> = {};
  if (form.name.trim() && form.name.trim() !== ws.name) patch.name = form.name.trim();
  if (form.emoji !== base.emoji) patch.emoji = form.emoji;
  if (form.attachment?.fileName !== base.attachment?.fileName) {
    patch.attachments = form.attachment ? [form.attachment] : [];
  }
  if (form.areaId !== base.areaId) patch.areaId = form.areaId || null;
  if (form.purpose.trim() !== base.purpose.trim()) patch.purpose = text(form.purpose);
  if (form.instructions.trim() !== base.instructions.trim()) patch.instructions = text(form.instructions);
  if (form.workResultGuidance.trim() !== base.workResultGuidance.trim()) patch.workResultGuidance = text(form.workResultGuidance);
  if (form.reviewBeforeHandoff !== base.reviewBeforeHandoff) patch.reviewBeforeHandoff = form.reviewBeforeHandoff;
  if (JSON.stringify(form.reviewDefaults) !== JSON.stringify(base.reviewDefaults)) patch.reviewDefaults = form.reviewDefaults;
  if (form.browserEnabled !== base.browserEnabled) patch.browserEnabled = form.browserEnabled;
  if (form.browserProfileId !== base.browserProfileId) patch.browserProfileId = form.browserProfileId;
  if (form.baseBranch.trim() !== base.baseBranch.trim()) patch.baseBranch = text(form.baseBranch);
  if (form.worktreeRoot.trim() !== base.worktreeRoot.trim()) patch.worktreeRoot = text(form.worktreeRoot);
  if (form.skipLiveConfirm !== base.skipLiveConfirm) patch.skipLiveConfirm = form.skipLiveConfirm;
  if (form.setupCommand.trim() !== base.setupCommand.trim()) patch.setupCommand = text(form.setupCommand);
  if (form.startCommand.trim() !== base.startCommand.trim()) patch.startCommand = text(form.startCommand);
  if (form.teardownCommand.trim() !== base.teardownCommand.trim()) patch.teardownCommand = text(form.teardownCommand);
  if (JSON.stringify(form.filesToCopy) !== JSON.stringify(base.filesToCopy)) patch.filesToCopy = form.filesToCopy;
  return patch;
}

/** Accept saved fields without replacing edits made after Save was pressed. */
function reconcileSavedForm(current: SetupForm, submitted: SetupForm, row: WorkspaceRecord): SetupForm {
  const saved = formFromWorkspace(row);
  const next = { ...current };
  for (const key of Object.keys(saved) as Array<keyof SetupForm>) {
    if (JSON.stringify(current[key]) === JSON.stringify(submitted[key])) {
      Object.assign(next, { [key]: saved[key] });
    }
  }
  return next;
}

/**
 * Everything about an agent (docs/agents-view-spec.md Phase 7): who it is,
 * what it is for, what it may use, where it lives, how its executions are
 * set up. Replaces the old workspace settings sheet.
 */
export function AgentSetup({ workspace }: { workspace: WorkspaceRecord }) {
  const { canConfigure, personalTools } = useAgentConfigurationScope();
  const { goHome } = useWorkNavigation();
  const { data: areas } = useAreas();
  const { data: devices } = useDevices();
  const homeName = devices?.find((d) => d.isHome)?.name ?? 'Ri';
  const update = useUpdateWorkspace();
  const { data: resultCapabilities } = useResultCapabilities();
  const archive = useArchiveWorkspace();
  const confirm = useConfirm();
  const { data: gh } = useQuery({
    queryKey: trpc.gh.statusGet.queryKey({}),
    queryFn: () => trpcClient.gh.statusGet.query({}),
    staleTime: 60_000,
    retry: false,
    enabled: true,
  });
  // The home's worktrees folder, which an empty Worktree root falls back to. A team's server keeps its own.
  const { data: worktreesFolder } = useQuery({ ...trpc.worktreesFolder.settings.queryOptions(), enabled: personalTools, retry: false });

  const profiles = useBrowsers({ enabled: personalTools }).data?.filter(({ kind }) => kind === 'profile') ?? [];
  const [namingProfile, setNamingProfile] = useState(false);

  const [form, setForm] = useState<SetupForm>(() => formFromWorkspace(workspace));
  const [savedWorkspace, setSavedWorkspace] = useState(workspace);
  const [observedWorkspace, setObservedWorkspace] = useState(workspace);
  const [pendingWorkspace, setPendingWorkspace] = useState<WorkspaceRecord | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [guidanceFeedback, setGuidanceFeedback] = useState<'saved' | 'inherited' | null>(null);
  const patch = patchFrom(form, savedWorkspace);
  const dirty = Object.keys(patch).length > 0;

  // Follow edits made elsewhere (the agent's main chat can change its
  // purpose and instructions) while the form is untouched. Unsaved edits are
  // never overwritten.
  if (workspace !== observedWorkspace) {
    setObservedWorkspace(workspace);
    if (!dirty && !saving && !update.isPending) {
      setSavedWorkspace(workspace);
      setForm(formFromWorkspace(workspace));
      setPendingWorkspace(null);
    } else {
      setPendingWorkspace(workspace);
    }
  } else if (pendingWorkspace && !dirty && !saving && !update.isPending) {
    setSavedWorkspace(pendingWorkspace);
    setForm(formFromWorkspace(pendingWorkspace));
    setPendingWorkspace(null);
  }

  const set = <K extends keyof SetupForm>(key: K, value: SetupForm[K]) => {
    setSaveError(false);
    setGuidanceFeedback(null);
    setForm((f) => ({ ...f, [key]: value }));
  };

  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const handleImageSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file?.type.startsWith('image/')) return;
    setUploading(true);
    try {
      const uploaded = await uploadAttachment(file);
      setForm((f) => ({ ...f, attachment: uploaded, emoji: null }));
    } catch (err) {
      toast.error(err instanceof Error ? apiErrorText(err) : 'Upload failed');
    } finally {
      setUploading(false);
    }
  };

  const purposeOver = form.purpose.trim().length > PURPOSE_MAX;
  const instructionsOver = form.instructions.trim().length > INSTRUCTIONS_MAX;
  const guidanceOver = form.workResultGuidance.length > WORK_RESULT_GUIDANCE_MAX;
  const guidanceStatus = saving
    ? 'Saving...'
    : 'workResultGuidance' in patch
      ? 'Unsaved preferences'
      : guidanceFeedback === 'saved'
        ? 'Preferences saved'
        : guidanceFeedback === 'inherited'
          ? 'Agent preferences cleared. Using shared preferences.'
          : !form.workResultGuidance.trim()
            ? 'Using shared preferences'
            : 'Saved for this agent';

  const save = () => {
    if (!canConfigure || !dirty || saving || update.isPending || purposeOver || instructionsOver || guidanceOver) return;
    const submitted = form;
    const savedGuidance = 'workResultGuidance' in patch;
    setSaving(true);
    setSaveError(false);
    setGuidanceFeedback(null);
    update.mutate(
      { id: workspace.id, ...patch },
      {
        onSuccess: (row) => {
          setSavedWorkspace(row);
          // The acknowledged write supersedes earlier deferred snapshots.
          setPendingWorkspace(null);
          setForm((current) => reconcileSavedForm(current, submitted, row));
          setSaving(false);
          if (savedGuidance) setGuidanceFeedback(row.workResultGuidance ? 'saved' : 'inherited');
          toast.success(`${row.name} saved`);
        },
        onError: () => {
          setSaving(false);
          setSaveError(true);
        },
      },
    );
  };

  const handleArchive = async () => {
    if (!canConfigure) return;
    const ok = await confirm({
      title: 'Archive this agent?',
      description: `"${workspace.name}" leaves your active list. Its chats are kept, and you can restore it later.`,
      confirmLabel: 'Archive',
    });
    if (!ok) return;
    const name = workspace.name;
    // Home on the click, not when the request returns: by then the person
    // may be somewhere else. A failure is a toast wherever they are. The
    // toasts hang off the promise because leaving unmounts this view, and
    // a mutate() callback doesn't run after its component unmounts.
    goHome();
    archive.mutateAsync(workspace.id).then(
      () => toast.success(`${name} archived`),
      (err: unknown) => toast.error(`Couldn't archive ${name}`, { description: apiErrorText(err) }),
    );
  };

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <div className="flex-1 min-h-0 overflow-y-auto">
        <fieldset disabled={!canConfigure} className="mx-auto max-w-2xl min-w-0 px-5 py-5 space-y-8">
          {!canConfigure && <p className="text-xs text-muted-foreground">Only the team owner can change this agent&apos;s setup. Members can start chats and use its approved tools.</p>}
          <Section title="Basics">
            <SystemField
              value={form.name}
              onChange={(e) => set('name', e.target.value)}
              className="w-full"
              label="Name"
            />
            <LabeledSetting label="Icon" hint="If empty and linked to an area, the area's icon shows instead.">
              <input ref={fileInputRef} type="file" accept="image/*" onChange={handleImageSelect} className="hidden" />
              {form.attachment ? (
                <div className="relative group inline-block">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={`/api/attachments/${form.attachment.fileName}`}
                    alt="Agent icon"
                    className="w-16 h-16 rounded-xl object-cover border border-border"
                  />
                  <RemoveBadge onClick={() => set('attachment', null)} label="Remove image" />
                </div>
              ) : (
                <div className="flex gap-3">
                  <div className="relative group">
                    <EmojiPicker onSelect={(e) => setForm((f) => ({ ...f, emoji: e, attachment: null }))}>
                      <button data-slot="image-picker"
                        type="button"
                        className={cn(
                          'w-16 h-16 rounded-xl border border-border flex flex-col items-center justify-center gap-1 transition-colors cursor-pointer',
                          form.emoji
                            ? 'text-3xl bg-accent/30'
                            : 'border-dashed border-2 text-muted-foreground hover:text-foreground hover:border-muted-foreground',
                        )}
                      >
                        {form.emoji ?? (
                          <>
                            <SmilePlus size={18} />
                            <span className="text-[9px] font-medium">Emoji</span>
                          </>
                        )}
                      </button>
                    </EmojiPicker>
                    {form.emoji && <RemoveBadge onClick={() => set('emoji', null)} label="Remove emoji" />}
                  </div>
                  <button data-slot="image-picker"
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={uploading}
                    className="w-16 h-16 rounded-xl border-2 border-dashed border-border flex flex-col items-center justify-center gap-1 text-muted-foreground hover:text-foreground hover:border-muted-foreground transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {uploading ? (
                      <Loader2 size={18} className="animate-spin" />
                    ) : (
                      <>
                        <ImagePlus size={18} />
                        <span className="text-[9px] font-medium">Image</span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </LabeledSetting>
            <NativeSelect
              value={form.areaId}
              onChange={(e) => set('areaId', e.target.value)}
              className="w-full"
              label="Area"
            >
              <option value="">None</option>
              {areas?.map((area) => (
                <option key={area.id} value={area.id}>
                  {area.emoji ? `${area.emoji} ${area.name}` : area.name}
                </option>
              ))}
            </NativeSelect>
            <TextArea
              aria-invalid={purposeOver}
              value={form.purpose}
              onChange={(e) => set('purpose', e.target.value)}
              rows={2}
              placeholder="Ship Ri: the app, its CLI and its docs"
              className="w-full"
              resize="vertical"
              label="Purpose"
              description="What this agent is for, in a sentence or two. The agent keeps this in mind."
              counter={{ value: form.purpose.trim().length, max: PURPOSE_MAX }}
            />
          </Section>

          <AgentFoldersSection workspace={workspace} />

          <Section
            title="Instructions"
            description="Standing instructions every chat in this agent receives when it starts. The agent follows them too."
          >
            <TextArea
              aria-invalid={instructionsOver}
              value={form.instructions}
              onChange={(e) => set('instructions', e.target.value)}
              rows={8}
              placeholder="Run pnpm ts before every commit. Keep changes small."
              className="w-full"
              purpose="code"
              resize="vertical"
              counter={{ value: form.instructions.trim().length, max: INSTRUCTIONS_MAX }}
              aria-label="Instructions"
            />
          </Section>

          <AgentSkillsSection workspace={workspace} />

          <Section title="Handoff review" description="Reviewer preferences apply only to work produced by this agent. They leave your authoring model and normal defaults unchanged.">
            <>
<TextArea
  id="agent-work-result-guidance"
  aria-describedby="agent-work-result-guidance-description agent-work-result-guidance-status"
  aria-invalid={guidanceOver || undefined}
  value={form.workResultGuidance}
  onChange={(e) => set('workResultGuidance', e.target.value)}
  maxLength={WORK_RESULT_GUIDANCE_MAX}
  rows={5}
  placeholder="e.g. Include links to the finished work and explain what needs my review."
  className="w-full"
  resize="vertical"
  label="Handoff and review preferences"
  counter={{ value: form.workResultGuidance.length, max: WORK_RESULT_GUIDANCE_MAX }}
  descriptionId="agent-work-result-guidance-description"
  description={
    <>
      Adds to your shared preferences in Settings. This agent&apos;s preferences take precedence
      when they conflict. Leave blank to inherit shared preferences. Used only for handoffs and
      reviews, not ordinary chat.
    </>
  }
/>
<p id="agent-work-result-guidance-status" role="status" aria-live="polite" className="mt-1 text-[11px] text-muted-foreground/60">
                {guidanceStatus}
              </p>
</>
            <ReviewerSelection
              value={Object.fromEntries(Object.entries(form.reviewDefaults ?? {}).filter(([, value]) => value != null)) as ReviewerOverrides}
              inheritedDefaults={null}
              onChange={(value) => set('reviewDefaults', Object.keys(value).length ? value : null)}
            />
            {form.reviewDefaults && <Button
              type="button"
              onClick={() => set('reviewDefaults', null)}
              variant="link"
              size="md"
            >Reset reviewer to normal settings</Button>}
            <label className="flex items-start justify-between gap-3 cursor-pointer">
              <span className="text-[12px] text-muted-foreground leading-relaxed">
                Review before handoff
                <span className="block text-[11px]">Have another agent review each handoff this agent saves. Each review takes time and uses your plan. Saving a reviewer choice does not turn this on.</span>
              </span>
              <Switch aria-label="Review before handoff" checked={form.reviewBeforeHandoff === true} onCheckedChange={(on) => set('reviewBeforeHandoff', on)} className="mt-0.5" />
            </label>
            {form.reviewBeforeHandoff === true && !resultCapabilities?.aiReviewEnabled && <p className="text-xs text-muted-foreground">This preference is saved, but automatic reviews wait until handoffs and reviews by another agent are on in settings.</p>}
          </Section>

          {/* One Apps section: every service is an app (docs/integrations-naming.md). Connected services and
              the person's own apps keep their own controls, since an agent's access to each works differently. */}
          {personalTools && <Section title={INTEGRATION_LABELS.plural}>
            <div className="space-y-5">
              <WorkspaceIntegrationsSection workspaceId={workspace.id} />
              <WorkspaceAppsSection workspaceId={workspace.id} workspaceName={workspace.name} />
            </div>
          </Section>}

          {personalTools && <Section title="Browser">
            <label className="flex items-start justify-between gap-3 cursor-pointer">
              <span className="text-[12px] text-muted-foreground/85 leading-relaxed">
                Let this agent use the browser
                <span className="block text-[11px] text-muted-foreground/60">
                  The agent and its chats can read and act on the web.
                </span>
              </span>
              <Switch checked={form.browserEnabled} onCheckedChange={(on) => set('browserEnabled', on)} className="mt-0.5" />
            </label>
            {form.browserEnabled && (
              <NativeSelect
                value={form.browserProfileId ?? ''}
                onChange={(e) => { if (e.target.value === NEW_PROFILE) setNamingProfile(true); else set('browserProfileId', e.target.value || null); }}
                className="w-full"
                label="Browser profile"
                description={form.browserProfileId ? 'It\'s signed in where you signed in on this profile, and not to your other accounts.' : 'It\'s signed in wherever you are. Pick another profile to give it different accounts.'}
              >
                <option value="">Your browser</option>
                {profiles.map(({ profile, name }) => <option key={profile} value={profile}>{name}</option>)}
                <option value={NEW_PROFILE}>New profile…</option>
              </NativeSelect>
            )}
            <ProfileNameDialog open={namingProfile} onOpenChange={setNamingProfile} onDone={(id) => set('browserProfileId', id)} />
          </Section>}

          <Section title="Git">
            {workspace.isGit && (
              <>
                <SystemField
                  value={form.baseBranch}
                  onChange={(e) => set('baseBranch', e.target.value)}
                  placeholder="main"
                  className="w-full"
                  purpose="code"
                  label="Base branch"
                />
                <SystemField
                  value={form.worktreeRoot}
                  onChange={(e) => set('worktreeRoot', e.target.value)}
                  placeholder={`${worktreesFolder?.folder ?? 'Ri folder/.work/worktrees'}/${workspace.slug}`}
                  className="w-full"
                  purpose="code"
                  label="Worktree root"
                  description={
                    personalTools
                      ? `Where ${homeName} puts this agent's worktrees. Empty uses the worktrees folder in Settings, under This computer, on the computer that runs ${homeName}. Other devices always use their own.`
                      : "Where this team's server puts this agent's worktrees. Empty uses its Ri folder."
                  }
                />
                <label className="flex items-start justify-between gap-3 cursor-pointer">
                  <span className="text-[12px] text-muted-foreground/85 leading-relaxed">
                    Confirm before Live sessions
                    <span className="block text-[11px] text-muted-foreground/60">
                      Show the explainer each time you start a Live session here. Turn off to launch directly with no
                      isolation.
                    </span>
                  </span>
                  <Switch
                    checked={!form.skipLiveConfirm}
                    onCheckedChange={(on) => set('skipLiveConfirm', !on)}
                    className="mt-0.5"
                  />
                </label>
              </>
            )}
            <Card padding="md" className="space-y-1.5">
              <InfoRow label="Repository" value={workspace.isGit ? 'yes' : 'no, a plain folder'} />
              {workspace.isGit && <InfoRow label="Remote" value={workspace.remoteName ?? 'none'} mono />}
              <GhRow gh={gh ?? null} />
            </Card>
          </Section>

          <Section
            title="Scripts and preview"
            description="Setup runs in each new worktree. Start is the dev server a preview runs. Teardown runs before a worktree is removed."
          >
            <WorktreeScriptsSection
              setupCommand={form.setupCommand}
              startCommand={form.startCommand}
              teardownCommand={form.teardownCommand}
              onSetupChange={(v) => set('setupCommand', v)}
              onStartChange={(v) => set('startCommand', v)}
              onTeardownChange={(v) => set('teardownCommand', v)}
              cwd={workspace.cwd}
            />
          </Section>

          {workspace.isGit && (
            <Section title="Files to copy" description="Ignored files, like .env, copied into each new worktree.">
              <FilesToCopySection value={form.filesToCopy} onChange={(v) => set('filesToCopy', v)} cwd={workspace.cwd} />
            </Section>
          )}

          {workspace.status !== 'archived' && (
            <div className="pt-2 border-t border-border/60">
              <Button
                onClick={handleArchive}
                variant="link"
                size="md"
                tone="danger"
                className="flex items-center gap-1.5"
              >
                <Archive size={11} />
                Archive agent
              </Button>
            </div>
          )}
        </fieldset>
      </div>

      {dirty && (
        <div className="shrink-0 flex items-center justify-end gap-2 border-t border-border bg-card px-5 py-2.5">
          <span className="mr-auto text-[11px] text-muted-foreground" role={saveError ? 'alert' : undefined}>
            {saveError ? 'Could not save. Your changes are still here. Try again.' : saving ? 'Saving...' : 'Unsaved changes'}
          </span>
          <Button
            onClick={() => {
              setSavedWorkspace(workspace);
              setPendingWorkspace(null);
              setForm(formFromWorkspace(workspace));
              setSaveError(false);
              setGuidanceFeedback(null);
            }}
            disabled={saving || update.isPending}
            variant="ghost"
            size="md"
          >
            Discard
          </Button>
          <Button
            onClick={save}
            disabled={saving || update.isPending || purposeOver || instructionsOver || guidanceOver}
            variant="primary"
            size="md"
            className="flex items-center gap-1.5"
          >
            {(saving || update.isPending) && <Loader2 size={13} className="animate-spin" />}
            Save
          </Button>
        </div>
      )}
    </div>
  );
}

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <div>
        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
        {description && <p className="mt-0.5 text-[11px] text-muted-foreground/75">{description}</p>}
      </div>
      {children}
    </section>
  );
}

// Holds image and emoji controls. Text fields use their own label and help API.
function LabeledSetting({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <div>
    <p className="mb-1.5 text-xs font-medium">{label}</p>
    {children}
    {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
  </div>;
}

function RemoveBadge({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <IconButton
      type="button"
      onClick={onClick}
      label={label}
      variant="ghost"
      size="xs"
      tone="danger"
      reveal
      className="absolute -top-1.5 -right-1.5 flex items-center justify-center"
    >
      <Trash2 size={10} />
    </IconButton>
  );
}

function InfoRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-muted-foreground/80">{label}</span>
      <span className={cn('text-foreground truncate', mono && 'font-mono')}>{value}</span>
    </div>
  );
}

function GhRow({ gh }: { gh: GhStatus | null }) {
  if (gh === null) return null;
  if (!gh.installed) {
    return (
      <Callout padding="sm" density="row" tone={"warning"} className="mt-1">
        <p className="text-amber-500 font-medium">gh not found</p>
        <p className="text-muted-foreground mt-0.5">
          Install with <code className="font-mono">brew install gh</code> to enable PR creation.
        </p>
      </Callout>
    );
  }
  if (!gh.authenticated) {
    return (
      <Callout padding="sm" density="row" tone={"warning"} className="mt-1">
        <p className="text-amber-500 font-medium">gh installed but not signed in</p>
        <p className="text-muted-foreground mt-0.5">
          Run <code className="font-mono">gh auth login</code> to enable GitHub features.
        </p>
      </Callout>
    );
  }
  return (
    <>
      <InfoRow label="gh" value={gh.version ?? 'installed'} mono />
      <InfoRow label="user" value={gh.user ?? 'unknown'} mono />
    </>
  );
}
