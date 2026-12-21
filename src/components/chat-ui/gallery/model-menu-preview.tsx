import { Checkbox } from '@/components/ui/checkbox';
import { useState } from 'react';
import { ModelMenuRows } from '@/components/chat-ui/model-menu/model-menu-rows';
import { ModelProviderChoice } from '@/components/chat-ui/model-menu/model-provider-setup';
import { HARNESS_IDS } from '@/lib/harness/registry';
import { Button } from '@/components/system/button';
import type { ModelFavorite } from '@/db/types';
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
  const [open, setOpen] = useState(true);
  const [adding, setAdding] = useState(false);
  const [setup, setSetup] = useState<ProviderId | null>(null);
  const [favorites, setFavorites] = useState<ModelFavorite[]>([{ harness: 'codex', modelId: 'gpt-6.1-sol' }]);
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
    setOpen(false);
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
    <div className="mx-auto w-full max-w-[680px]">
      <div hidden={!open} className="ri-model-menu-preview overflow-hidden rounded-xl border border-border bg-card shadow-lg">
        <ModelMenuContent
          current={{ harness: selection.harness, label: selection.model.label }}
          providers={[...new Set(MODELS.map((row) => row.harness))]}
          onRefreshModels={() => {}}
          onClose={() => { setPending(null); setOpen(false); }}
          onAddProvider={() => { setSetup(null); setAdding(true); }}
          pick={pendingPick}
          effort={effort}
          efforts={efforts}
          onEffortChange={level => { setEffort(level); setOpen(false); }}
          speed={{
            value: speed,
            modes,
            onChange: value => { setSpeed(value); setOpen(false); },
            pending: state === 'pending',
          }}
          onManageModels={() => setManage(true)}
        >
          <ModelMenuRows rows={MODELS.map(row => ({ ...row,
            selected: row.harness === selection.harness && row.model.id === selection.model.id,
            startsNewChat: row.harness !== selection.harness,
          }))} favorites={favorites}
            onFavorite={(row, favorite) => setFavorites(current => [...current.filter(item => item.harness !== row.harness || item.modelId !== row.model.id), ...(favorite ? [{ harness: row.harness, modelId: row.model.id }] : [])])}
            onSelect={row => pick(row)} />
        </ModelMenuContent>
      </div>
      <Button type="button" variant="secondary" onClick={() => setOpen(true)}
        aria-label="Current model"
        className="mt-4 inline-flex max-w-full items-center gap-1.5"
      >
        <HarnessMark id={selection.harness} />
        <ModelMenuLabel
          model={selection.model.label}
          effort={efforts.find((option) => option.id === effort)?.label}
          speed={modes.includes(speed) ? speed : 'default'}
        />
      </Button>
      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent className="max-w-xl" aria-describedby="example-provider-description">
          <DialogHeader><DialogTitle>{setup ? findProvider(setup)?.name : 'Add provider'}</DialogTitle></DialogHeader>
          <p id="example-provider-description" className="text-sm text-muted-foreground">{setup ? 'In Ri, this opens the provider’s install and sign-in controls on your computer. This example connects no accounts.' : 'Choose a provider to connect on your computer. These are example connection states.'}</p>
          {setup ? <Button type="button" variant="secondary" onClick={() => setSetup(null)}>Back to providers</Button> : <div className="grid gap-2 sm:grid-cols-2">{HARNESS_IDS.map(harness => <ModelProviderChoice key={harness} harness={harness} onChoose={() => setSetup(harness)} status={<span className="text-xs text-muted-foreground">{harness === 'codex' ? 'Connected' : 'Not connected'}</span>} action={harness === 'codex' ? 'Manage connection' : 'Connect account'} />)}</div>}
        </DialogContent>
      </Dialog>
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
