import { useEffect, useRef, useState } from 'react';
import { ModelPicker } from '@/components/chat-ui/model-picker/model-picker';
import { ModelChipLabel } from '@/components/chat-ui/model-picker/model-chip';
import { ModelProviderChoice } from '@/components/chat-ui/model-picker/model-provider-setup';
import { rowKey, type PickerRow } from '@/components/chat-ui/model-picker/picker-sections';
import { useModelDraft, type ModelChoice } from '@/components/chat-ui/model-picker/use-model-draft';
import { HarnessMark } from '@/components/settings/harness-connection-ui';
import { Button } from '@/components/system/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/system/dialog';
import { Checkbox } from '@/components/ui/checkbox';
import type { EffortLevel, ModelFavorite } from '@/db/types';
import { effortForModel, effortOptionsForModel, explicitVariantForModel, findProvider, type ModelOption, type ProviderId } from '@/lib/harness/options';
import { HARNESS_IDS } from '@/lib/harness/registry';
import { serviceTierForModel, serviceTierOptions } from '@/lib/harness/service-tiers';
import { offersUltracode, ultracodeForModel } from '@/lib/harness/ultracode';

const EFFORTS: EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const tiers = (...ids: string[]) => ids.map(id => ({ id, name: id, availability: 'available' as const }));
const row = (harness: ProviderId, id: string, label: string, usedAt: number | null, listed = true, extra: Partial<ModelOption> = {}): PickerRow =>
  ({ harness, listed, usedAt, model: { id, label, supportedEfforts: EFFORTS, ...extra } });
const speeds = { serviceTiers: tiers('default', 'priority', 'ultrafast') };

// Fictional capability sets, as long as a real catalog gets. Not a provider support table.
const MODELS: PickerRow[] = [
  row('codex', 'sol', '6.1 Sol', 90, true, speeds),
  row('codex', 'astra', '6 Astra', 80, true, speeds),
  row('codex', 'luna', '6 Luna', null, true, { supportedEfforts: ['low', 'medium', 'high'] }),
  row('codex', 'terra', '5.6 Terra', null, false),
  row('claude', 'opus', 'Opus', 70, true, { serviceTiers: tiers('default', 'fast'), supportsUltracode: true }),
  row('claude', 'sonnet', 'Sonnet', 60, true, { supportsUltracode: true }),
  row('claude', 'haiku', 'Haiku', null, true, { supportsUltracode: false }),
  row('claude', 'opus-old', 'Opus 4.8', null, false),
  row('cursor', 'auto', 'Auto', 50, true, { supportedEfforts: [] }),
  ...['Sonnet 5.5', 'Opus 5.5', 'Haiku 5.5'].map((label, index) => row('opencode', `anthropic-${index}`, `Claude ${label}`, null, index === 0, { providerName: 'Anthropic' })),
  ...Array.from({ length: 40 }, (_, index) => row('opencode', `openai-${index}`, `GPT example ${index + 1}`, null, index === 0, { providerName: 'OpenAI' })),
];
const PROVIDERS = [...new Set(MODELS.map(item => item.harness))];
const find = (id: string) => MODELS.find(item => item.model.id === id)!;
const choiceOf = ({ harness, model }: PickerRow, effort: EffortLevel | null, serviceTier: string | null, ultracode = false): ModelChoice =>
  ({ harness, model, variant: explicitVariantForModel(model, null), effort: effortForModel(harness, model, effort), serviceTier: serviceTierForModel(harness, model, serviceTier), ultracode: ultracodeForModel(harness, model, ultracode) });

export function ModelPickerPreview({ state }: { state: string }) {
  const [saved, setSaved] = useState(() => state === 'ultracode' ? choiceOf(find('opus'), 'xhigh', 'default', true)
    : choiceOf(find(state === 'unsupported' ? 'auto' : 'sol'), 'high', 'default'));
  const [open, setOpen] = useState(true);
  const [models, setModels] = useState(() => state === 'first' ? MODELS.map(item => ({ ...item, usedAt: null })) : MODELS);
  const [favorites, setFavorites] = useState<ModelFavorite[]>(state === 'first' ? [] : [{ harness: 'codex', modelId: 'sol' }, { harness: 'claude', modelId: 'opus' }]);
  const [defaultKey, setDefaultKey] = useState('codex:sol');
  const [dialog, setDialog] = useState<'providers' | 'models' | null>(null);
  const [setup, setSetup] = useState<ProviderId | null>(null);
  const draft = useModelDraft({
    saved, open, onOpenChange: setOpen, onApply: setSaved,
    settingsFor: (harness, model) => {
      const { variant, effort, serviceTier, ultracode } = choiceOf({ harness, model, listed: true, usedAt: null }, saved.effort, saved.serviceTier, saved.ultracode);
      return { variant, effort, serviceTier, ultracode };
    },
    newChatReason: next => {
      const keep = `with ${next.model.label}. Your current chat stays in history.`;
      if (next.harness !== saved.harness) return `Starts a fresh chat on ${findProvider(next.harness)?.name} ${keep}`;
      return state === 'running' && next.model.id !== saved.model.id ? `This chat is working, so the change starts a fresh chat ${keep}` : null;
    },
  });
  // The pick states open as they are just after a tap on the row.
  const opened = useRef(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const id = state === 'picked' ? 'codex:astra' : state === 'new-chat' ? 'claude:opus' : null;
    if (!id || opened.current) return;
    opened.current = true;
    box.current?.querySelector<HTMLElement>(`[cmdk-item][data-value="${id}"]`)?.click();
  }, [state]);

  const { choice, reason } = draft;
  const key = rowKey(choice);
  const effort = effortOptionsForModel(saved.harness, saved.model).find(option => option.id === saved.effort);
  return (
    <div className="mx-auto w-full max-w-[640px]">
      <div ref={box} hidden={!open} className="overflow-hidden rounded-xl border border-border bg-popover shadow-lg">
        {open && <ModelPicker
          rows={models.map(item => ({ ...item, current: rowKey(item) === key, isDefault: rowKey(item) === defaultKey, startsNewChat: draft.startsNewChat(item) }))}
          favorites={favorites}
          onFavorite={(item, favorite) => setFavorites(current => [...current.filter(other => other.harness !== item.harness || other.modelId !== item.model.id),
            ...(favorite ? [{ harness: item.harness, modelId: item.model.id }] : [])])}
          providers={PROVIDERS}
          selection={{ harness: choice.harness, label: choice.model.label, efforts: effortOptionsForModel(choice.harness, choice.model), effort: choice.effort }}
          onPick={draft.onPick}
          onEffort={draft.onEffort}
          speed={{ value: choice.serviceTier, options: serviceTierOptions(choice.model), onChange: draft.onSpeed }}
          ultracode={offersUltracode(choice.harness, choice.model, choice.ultracode) ? { on: choice.ultracode, onChange: draft.onUltracode } : undefined}
          locked={state === 'running' && key === rowKey(saved) ? 'You can change this when the current turn finishes.' : undefined}
          newChat={reason ? { reason, onStart: draft.startNewChat, onCancel: draft.cancelNewChat } : undefined}
          onClose={() => draft.setOpen(false)}
          changed={draft.changed}
          onRefresh={() => {}}
          onAddProvider={() => { setSetup(null); setDialog('providers'); }}
          onManage={() => setDialog('models')}
          makeDefault={key === defaultKey ? undefined : { hint: `New chats start on ${MODELS.find(item => rowKey(item) === defaultKey)?.model.label} now`, onMake: () => setDefaultKey(key) }}
        />}
      </div>
      <Button type="button" variant="secondary" onClick={() => draft.setOpen(!open)} aria-label="Current model" className="mt-4 inline-flex max-w-full items-center gap-1.5">
        <HarnessMark id={saved.harness} />
        <ModelChipLabel model={saved.model.label} effort={effort?.label} speed={saved.serviceTier} ultracode={saved.ultracode} />
      </Button>
      <Dialog open={dialog === 'providers'} onOpenChange={next => setDialog(next ? 'providers' : null)}>
        <DialogContent className="max-w-xl" aria-describedby="example-provider-description">
          <DialogHeader><DialogTitle>{setup ? findProvider(setup)?.name : 'Add provider'}</DialogTitle></DialogHeader>
          <p id="example-provider-description" className="text-sm text-muted-foreground">{setup ? 'In Ri, this opens the provider’s install and sign-in controls on your computer. This example connects no accounts.' : 'Choose a provider to connect on your computer. These are example connection states.'}</p>
          {setup ? <Button type="button" variant="secondary" onClick={() => setSetup(null)}>Back to providers</Button> : <div className="grid gap-2 sm:grid-cols-2">{HARNESS_IDS.map(harness => <ModelProviderChoice key={harness} harness={harness} onChoose={() => setSetup(harness)} status={<span className="text-xs text-muted-foreground">{harness === 'codex' ? 'Connected' : 'Not connected'}</span>} action={harness === 'codex' ? 'Manage connection' : 'Connect account'} />)}</div>}
        </DialogContent>
      </Dialog>
      <Dialog open={dialog === 'models'} onOpenChange={next => setDialog(next ? 'models' : null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Visible models</DialogTitle></DialogHeader>
          <p className="text-xs text-muted-foreground">Keep the models you use in the menu.</p>
          <div className="space-y-3">
            {models.filter(item => item.harness === choice.harness).slice(0, 8).map(item => (
              <label key={rowKey(item)} className="flex items-center gap-2 text-sm">
                <Checkbox checked={item.listed} onCheckedChange={checked => setModels(current => current.map(other => rowKey(other) === rowKey(item) ? { ...other, listed: checked === true } : other))} />
                {item.model.label}
              </label>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
