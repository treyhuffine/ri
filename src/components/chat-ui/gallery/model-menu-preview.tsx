import { Checkbox } from '@/components/ui/checkbox';
import { useState } from 'react';
import { ModelMenuProvider } from '@/components/chat-ui/model-menu/model-menu-provider';
import { HarnessMark } from '@/components/settings/harness-connection-ui';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/system/dialog';
import {
  ModelMenuContent,
  ModelMenuLabel,
  type ModelMenuPick,
  type SpeedMode,
} from '@/components/chat-ui/model-menu/model-menu';
import {
  effortOptionsForModel,
  explicitEffortForModel,
  findProvider,
  type ModelOption,
  type ProviderId,
} from '@/lib/harness/options';
import type { EffortLevel } from '@/db/types';

// Fictional capability sets for exercising the UI, not a provider support table.
const MODELS: { harness: ProviderId; model: ModelOption }[] = [
  {
    harness: 'claude',
    model: {
      id: 'opus',
      label: 'Opus',
      supportedEfforts: ['low', 'medium', 'high', 'max'],
    },
  },
  {
    harness: 'codex',
    model: {
      id: 'gpt-6.1-sol',
      label: '6.1 Sol',
      supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
    },
  },
  {
    harness: 'codex',
    model: {
      id: 'gpt-6-astra',
      label: '6 Astra',
      supportedEfforts: ['medium', 'high', 'xhigh', 'max'],
    },
  },
  { harness: 'cursor', model: { id: 'auto', label: 'Auto' } },
];

export function ModelMenuPreview({ state }: { state: string }) {
  const [selection, setSelection] = useState(
    MODELS[state === 'unsupported' ? 3 : state === 'fast-only' ? 0 : 1],
  );
  const [effort, setEffort] = useState<EffortLevel>('high');
  const [speed, setSpeed] = useState<SpeedMode>('default');
  const [visible, setVisible] = useState(['opus', 'gpt-6.1-sol', 'auto']);
  const [manage, setManage] = useState(false);
  // The pick states open on a model's effort screen, as just after tapping it.
  const [pending, setPending] = useState<(typeof MODELS)[number] | null>(
    state === 'picked' ? MODELS[2] : state === 'new-chat' ? MODELS[0] : null,
  );
  const efforts = effortOptionsForModel(selection.harness, selection.model);
  const modes: readonly SpeedMode[] =
    state === 'unsupported' || selection.harness === 'cursor'
      ? []
      : state === 'fast-only' || selection.harness === 'claude'
        ? ['default', 'fast']
        : ['default', 'fast', 'ultrafast'];
  const apply = (row: (typeof MODELS)[number], level: EffortLevel | null) => {
    setVisible((current) => [...new Set([...current, row.model.id])]);
    setSelection(row);
    setEffort(level ?? explicitEffortForModel(row.harness, row.model, effort));
    if (row.harness !== selection.harness) setSpeed('default');
    setPending(null);
  };
  const pick = (row: (typeof MODELS)[number]) => {
    if (effortOptionsForModel(row.harness, row.model).length) setPending(row);
    else apply(row, null);
  };
  const provider = pending ? findProvider(pending.harness)?.name ?? pending.harness : '';
  const pendingPick: ModelMenuPick | null = pending ? {
    harness: pending.harness,
    label: pending.model.label,
    efforts: effortOptionsForModel(pending.harness, pending.model),
    effort: explicitEffortForModel(pending.harness, pending.model, effort),
    newChat: pending.harness === selection.harness ? undefined : {
      title: `Switch to ${provider}?`,
      description: `Starts a fresh chat on ${provider} with ${pending.model.label}. Your current chat stays in history.`,
      onStart: (level) => apply(pending, level),
    },
    onChoose: (level) => apply(pending, level),
    onBack: () => setPending(null),
  } : null;
  return (
    <div className="mx-auto w-80 max-w-full">
      <div className="ri-model-menu-preview overflow-hidden rounded-xl border border-border bg-card shadow-lg">
        <ModelMenuContent
          current={{ harness: selection.harness, label: selection.model.label }}
          providers={[...new Set(MODELS.map((row) => row.harness))]}
          onRefreshModels={() => {}}
          pick={pendingPick}
          effort={effort}
          efforts={efforts}
          onEffortChange={setEffort}
          speed={{
            value: speed,
            modes,
            onChange: setSpeed,
            pending: state === 'pending',
          }}
          onManageModels={() => setManage(true)}
        >
          {[...new Set(MODELS.map((row) => row.harness))].map((harness) => (
            <ModelMenuProvider
              key={harness}
              harness={harness}
              models={MODELS.filter(
                (row) =>
                  row.harness === harness && visible.includes(row.model.id),
              ).map((row) => row.model)}
              additionalModels={MODELS.filter(
                (row) =>
                  row.harness === harness && !visible.includes(row.model.id),
              ).map((row) => row.model)}
              selectedModel={
                selection.harness === harness ? selection.model.id : null
              }
              startsNewChat={selection.harness !== harness}
              onSelect={(model) => pick({ harness, model })}
            />
          ))}
        </ModelMenuContent>
      </div>
      <div
        aria-label="Current model"
        className="mt-4 inline-flex max-w-full items-center gap-1.5 rounded-md border border-border px-2 py-1 text-[11px]"
      >
        <HarnessMark id={selection.harness} />
        <ModelMenuLabel
          model={selection.model.label}
          effort={efforts.find((option) => option.id === effort)?.label}
          speed={modes.includes(speed) ? speed : 'default'}
        />
      </div>
      <Dialog open={manage} onOpenChange={setManage}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Visible models</DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground">
            Keep the models you use in the menu.
          </p>
          <div className="space-y-3">
            {MODELS.map((row) => (
              <label
                key={row.model.id}
                className="flex items-center gap-2 text-sm"
              >
                <Checkbox
                  checked={visible.includes(row.model.id)}
                  onCheckedChange={(checked) =>
                    setVisible((current) =>
                      (checked === true)
                        ? [...current, row.model.id]
                        : current.filter((id) => id !== row.model.id),
                    )
                  }
                />
                {row.model.label}
              </label>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
