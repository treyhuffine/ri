'use client';
import { Card } from '@/components/system/card';

import { ChoiceRow } from '@/components/system/choice-row';
import { StatusBadge } from '@/components/system/status-badge';

import { SegmentedControl } from '@/components/system/segmented-control';

import { usePersonalServices } from '@/components/home/use-personal-services';
import { trpcClient } from '@/lib/trpc/client';

import { Switch } from '@/components/ui/switch';
import { effectiveVoiceModel, VOICE_MODELS, VOICE_MODEL_MAP, type VoiceModel } from '@/constants/voice-models';
import { useUpdateUserState, useUserState } from '@/hooks/use-user-state';
import type { ProviderStatus } from '@/hooks/use-voice-input';
import { AlertCircle, CheckCircle2, ChevronDown, Cloud, Globe, Mic, Server } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { isSpeechModel } from '@/lib/stt/managed/model';
import { ManagedSpeechSettings } from './managed-speech-settings';

const PROVIDER_LABELS: Record<string, { label: string; icon: typeof Server }> = {
  local: { label: 'Local', icon: Server },
  groq: { label: 'Cloud (Groq)', icon: Cloud },
  web: { label: 'Browser', icon: Globe },
};

const PROVIDER_TABS = ['all', 'local', 'cloud', 'web'] as const;
type ProviderTab = (typeof PROVIDER_TABS)[number];

function Dots({ value, color }: { value: number; color: string }) {
  const filled = Math.round(value / 2);
  return (
    <span className="inline-flex items-center gap-0.5">
      {Array.from({ length: 5 }, (_, i) => (
        <span
          key={i}
          className={`inline-block h-1.5 w-1.5 rounded-full ${i < filled ? color : 'bg-muted-foreground/20'}`}
        />
      ))}
    </span>
  );
}

function ModelCard({
  model,
  isSelected,
  providerStatus,
  onSelect,
}: {
  model: VoiceModel;
  isSelected: boolean;
  providerStatus: ProviderStatus | null;
  onSelect: () => void;
}) {
  const status = providerStatus?.[model.provider];
  // Ri runs local speech itself: this one is downloaded, could be, or only runs on a service of their own.
  const managed = model.provider === 'local' ? providerStatus?.local.managedModels : undefined;
  const needsExternal = !!managed && !isSpeechModel(model.id);
  const needsDownload = isSpeechModel(model.id) && (managed ? !managed.includes(model.id) : !!providerStatus?.local.installable && !providerStatus.local.available);
  const isAvailable = !needsExternal && !needsDownload && (status?.available ?? false);
  const isConfigured = status?.configured ?? false;
  const needsSetup = !isConfigured && model.provider !== 'local';
  const needsServer = model.provider === 'local' && !isAvailable;

  return (
    <ChoiceRow
      onClick={onSelect}

      aria-pressed={isSelected}
      className="w-full text-left"
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-medium text-foreground">{model.label}</p>
              {isSelected && (
                <StatusBadge >Active</StatusBadge>
              )}
              {needsSetup && (
                <StatusBadge tone={"warning"} >Setup Required</StatusBadge>
              )}
              {needsServer && (
                <StatusBadge tone={"warning"} >{needsExternal ? 'Needs your own service' : needsDownload ? 'Not downloaded' : 'Unavailable'}</StatusBadge>
              )}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground/70">
              <span className="flex items-center gap-1">
                <Globe size={10} />
                {model.language === 'multilingual' ? 'Multilingual' : 'English-only'}
              </span>
              <span className="flex items-center gap-1">
                Speed <Dots value={model.speed} color="bg-emerald-500" />
              </span>
              <span className="flex items-center gap-1">
                Accuracy <Dots value={model.accuracy} color="bg-blue-500" />
              </span>
            </div>
            <p className="mt-1 text-[11px] text-muted-foreground/60">{model.description}</p>
          </div>
          {isAvailable && isConfigured && !isSelected && (
            <CheckCircle2 size={14} className="mt-0.5 shrink-0 text-muted-foreground/30" />
          )}
          {isSelected && <CheckCircle2 size={14} className="mt-0.5 shrink-0 text-primary" />}
          {(needsSetup || needsServer) && <AlertCircle size={14} className="mt-0.5 shrink-0 text-amber-500" />}
        </div>

        {needsSetup && (
          <div className="mt-2 rounded bg-muted/50 px-2 py-1.5 text-[11px] text-muted-foreground/60">
            {model.provider === 'web' ? 'Speech recognition is not supported in this browser.' : 'Configure your Groq key in Runtime setup under Updates settings.'}
          </div>
        )}
        {needsServer && (
          <div className="mt-2 rounded bg-muted/50 px-2 py-1.5 text-[11px] text-muted-foreground/60">
            {needsExternal ? 'Ri doesn’t run this model itself. Turn off speech on this computer to use it on your own speech service.' : needsDownload ? 'Download it above to use it.' : 'Download a model above, or set up your own speech service in Runtime setup.'}
          </div>
        )}
      </div>
    </ChoiceRow>
  );
}

/**
 * Voice input preferences: auto-send toggle + the speech-to-text model picker
 * (with live provider availability probing). Persists to
 * `user_state.voiceAutoSend` / `voiceModel`.
 */
export function VoiceSection({ manageHost = true }: { manageHost?: boolean } = {}) {
  const serverSpeech = usePersonalServices();
  const { data: userState } = useUserState();
  const update = useUpdateUserState();
  const [providerStatus, setProviderStatus] = useState<ProviderStatus | null>(null);
  const [activeTab, setActiveTab] = useState<ProviderTab>('all');
  const [modelPickerOpen, setModelPickerOpen] = useState(true);

  const selectedModelId = serverSpeech ? effectiveVoiceModel(userState?.voiceModel, providerStatus?.local.managedModels) : 'web/speech-recognition';
  const selectedModel = VOICE_MODEL_MAP.get(selectedModelId);
  const autoSend = userState?.voiceAutoSend ?? true;

  useEffect(() => {
    let cancelled = false;
    const probe = () => {
      if (!serverSpeech) {
        const web = !!(window.SpeechRecognition || window.webkitSpeechRecognition);
        setProviderStatus({ local: { available: false, configured: false }, groq: { available: false, configured: false }, web: { available: web, configured: web } });
        return;
      }
      void trpcClient.transcribe.status.query({})
      .then((data) => {
        if (!cancelled) setProviderStatus({ ...data.providers, web: { available: !!(window.SpeechRecognition || window.webkitSpeechRecognition), configured: !!(window.SpeechRecognition || window.webkitSpeechRecognition) } });
      })
      .catch(() => {}); };
    probe();
    window.addEventListener('ri:voice-providers-changed', probe);
    return () => {
      cancelled = true;
      window.removeEventListener('ri:voice-providers-changed', probe);
    };
  }, [serverSpeech]);

  const handleSelectModel = useCallback(
    (modelId: string) => {
      update.mutate({ voiceModel: modelId });
      setModelPickerOpen(false);
    },
    [update],
  );

  const filteredModels = VOICE_MODELS.filter((m) => {
    if (!serverSpeech) return m.provider === 'web';
    if (activeTab === 'all') return true;
    if (activeTab === 'cloud') return m.provider === 'groq';
    return m.provider === activeTab;
  });

  return (
    <div className="space-y-4">
      {manageHost && serverSpeech && <ManagedSpeechSettings selected={selectedModelId} onSelect={(voiceModel) => update.mutate({ voiceModel })} />}
      {!serverSpeech && <p className="text-sm text-muted-foreground">Team voice uses speech recognition in your browser. Audio is handled by the speech service in your browser.</p>}
      <Card as="label" padding="md" className="flex cursor-pointer items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10">
            <Mic size={16} className="text-primary" />
          </div>
          <div>
            <p className="text-sm font-medium text-foreground">Auto-send voice messages</p>
            <p className="text-[11px] text-muted-foreground/60">
              When you stop speaking, your message is sent with your words in it. Turned off, the words wait in the box for you.
            </p>
          </div>
        </div>
        <Switch
          checked={autoSend}
          onCheckedChange={(next) => update.mutate({ voiceAutoSend: next })}
          aria-label="Auto-send voice messages"
        />
      </Card>

      <ChoiceRow aria-expanded={modelPickerOpen}
        onClick={() => setModelPickerOpen((v) => !v)}
        className="w-full text-left"
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-[11px] text-muted-foreground/60">Default model</p>
              <p className="mt-0.5 text-sm font-medium text-foreground">{selectedModel?.label ?? selectedModelId}</p>
            </div>
            <ChevronDown size={14} className={`text-muted-foreground transition-transform ${modelPickerOpen ? 'rotate-180' : ''}`} />
          </div>
          {selectedModel && (
            <div className="mt-1.5 flex items-center gap-3 text-[11px] text-muted-foreground/60">
              <span>{selectedModel.language === 'multilingual' ? 'Multilingual' : 'English-only'}</span>
              <span>·</span>
              <span>{PROVIDER_LABELS[selectedModel.provider]?.label}</span>
            </div>
          )}
        </div>
      </ChoiceRow>

      {modelPickerOpen && (
        <div className="space-y-3">
          <SegmentedControl mode="choice" ariaLabel="Voice provider" value={serverSpeech ? activeTab : 'web'} onChange={setActiveTab} options={(serverSpeech ? PROVIDER_TABS : ['web'] as const).map(tab => ({value:tab,label:tab === 'all' ? 'All' : tab === 'cloud' ? 'Cloud' : tab === 'local' ? 'Local' : 'Browser'}))} />
          <div className="space-y-2">
            {filteredModels.map((model) => (
              <ModelCard
                key={model.id}
                model={model}
                isSelected={model.id === selectedModelId}
                providerStatus={providerStatus}
                onSelect={() => handleSelectModel(model.id)}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
