'use client';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/system/button';
import { ProgressBar } from '@/components/system/progress-bar';
import { Callout } from '@/components/system/callout';
import { Card } from '@/components/system/card';
import { ChoiceGroup, ChoiceRow } from '@/components/system/choice-row';
import { Field } from '@/components/system/field';
import { Select, SelectContent, SelectItem, SelectValue } from '@/components/system/select';
import { SelectField } from '@/components/system/select-field';
import { StatusBadge } from '@/components/system/status-badge';
import { trpc } from '@/lib/trpc/client';
import { DEFAULT_LOCAL_MODEL, LOCAL_MODEL_IDS, LOCAL_MODELS, localModelBytes, type LocalModelId } from '@/lib/embeddings/local/model';
import { SERVICE_IDS, SERVICES, type ServiceId } from '@/lib/embeddings/services';
import type { SearchIndexStatus } from '@/lib/embeddings/indexer';

const mb = (bytes: number) => bytes >= 1000 * 1024 ** 2 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;
const count = (value: number) => value.toLocaleString();

/** One radio value per option: a local model, a service, or another provider. */
type Option = `local:${LocalModelId}` | `service:${ServiceId}` | 'custom';
const optionOf = (choice: SearchIndexStatus['choice']): Option =>
  choice.kind === 'local' ? `local:${choice.model}` : choice.kind === 'service' ? `service:${choice.service}` : 'custom';

/** How search works in this Ri, and what indexes it (docs/search.md). */
export function SearchSection() {
  const client = useQueryClient();
  const options = trpc.searchIndex.status.queryOptions();
  const { data: status, error } = useQuery({
    ...options,
    // Quick while something is changing, slow once it's settled.
    refetchInterval: (query) => (busy(query.state.data) ? 2000 : 15_000),
  });
  const settle = (next: SearchIndexStatus) => client.setQueryData(options.queryKey, next);
  const useLocal = useMutation(trpc.searchIndex.useLocal.mutationOptions({ onSuccess: settle, onError: (e) => toast.error(e.message) }));
  const retry = useMutation(trpc.searchIndex.retry.mutationOptions({ onSuccess: settle, onError: (e) => toast.error(e.message) }));
  const [selected, setSelected] = useState<Option | null>(null);
  useEffect(() => { if (status) setSelected((current) => current ?? optionOf(status.choice)); }, [status]);

  if (error) return <p className="text-sm text-muted-foreground">Search settings are managed by the owner of this Ri.</p>;
  if (!status || !selected) return <p className="text-sm text-muted-foreground">Checking search…</p>;
  if (status.team) return <p className="text-sm text-muted-foreground">A team searches by keyword. Search by meaning runs in each person’s own Ri.</p>;

  const active = optionOf(status.choice);
  const choose = (value: Option) => {
    setSelected(value);
    // A model on this computer is used as soon as it's picked. A service waits for its key.
    if (value.startsWith('local:') && value !== active) useLocal.mutate({ model: value.slice('local:'.length) as LocalModelId });
  };

  return (
    <div className="@container space-y-6">
      <SearchStatus status={status} retrying={retry.isPending} onRetry={() => retry.mutate()} />

      <ChoiceGroup asChild name="search-provider" value={selected} disabled={useLocal.isPending} onValueChange={(value) => choose(value as Option)}>
        <div role="group" aria-label="What indexes your records" className="space-y-6">
          <Group title="On this computer" note={status.localSupported ? 'Your records stay on this computer, and it costs nothing. Most accurate first, from a test on real tasks. The model downloads by itself and is kept out of backups.' : status.localUnavailable}>
            {LOCAL_MODEL_IDS.map((id) => {
              const model = LOCAL_MODELS[id];
              return (
                <Choice key={id} value={`local:${id}`} disabled={!status.localSupported}
                  title={<>{model.label}<span className="font-normal text-muted-foreground">{model.maker}</span>{id === DEFAULT_LOCAL_MODEL && <StatusBadge>Recommended</StatusBadge>}<InUse when={active === `local:${id}`} /></>}
                  description={<>
                    <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                      <span className="flex items-center gap-1">Speed <Dots value={model.speed} color="bg-emerald-500" /></span>
                      <span className="flex items-center gap-1">Accuracy <Dots value={model.accuracy} color="bg-blue-500" /></span>
                      <span>{model.languages}</span>
                      <span>{mb(localModelBytes(model))} download</span>
                      <span>Up to {memory(model.memory)}</span>
                    </span>
                    <span className="mt-0.5 block">{model.summary}</span>
                  </>} />
              );
            })}
          </Group>

          <Group title="With an API key" note="Each record’s text, and what you search for, is sent to the service you pick. Bring a key from your account there.">
            {SERVICE_IDS.map((id) => {
              const service = SERVICES[id];
              return (
                <div key={id}>
                  <Choice value={`service:${id}`} title={<>{service.label}<InUse when={active === `service:${id}`} /></>} description={service.summary} />
                  {selected === `service:${id}` && <Indented><ServiceForm service={id} status={status} onSaved={settle} /></Indented>}
                </div>
              );
            })}
            <div>
              <Choice value="custom" title={<>Another provider<InUse when={active === 'custom'} /></>} description="Any service with the OpenAI embeddings API, like Ollama, LM Studio or OpenRouter." />
              {selected === 'custom' && <Indented><CustomProviderForm status={status} onSaved={settle} /></Indented>}
            </div>
          </Group>
        </div>
      </ChoiceGroup>

      <p className="text-[11px] text-muted-foreground">
        Switching indexes every record again in the background. Keyword search works the whole time.
        {' '}The models on this computer come with their own terms:{' '}
        {LOCAL_MODEL_IDS.map((id, index) => (
          <span key={id}>{index > 0 && ', '}<a className="underline" href={LOCAL_MODELS[id].license.url} target="_blank" rel="noreferrer">{LOCAL_MODELS[id].label}, {LOCAL_MODELS[id].license.name}</a></span>
        ))}.
      </p>
    </div>
  );
}

const memory = (megabytes: number) => megabytes >= 1000 ? `${(megabytes / 1024).toFixed(1)} GB memory` : `${Math.round(megabytes / 10) * 10} MB memory`;

/** Five dots for a 1 to 10 rating, the way Voice shows its models. */
function Dots({ value, color }: { value: number; color: string }) {
  const filled = Math.round(value / 2);
  return (
    <span className="inline-flex items-center gap-0.5" role="img" aria-label={`${filled} of 5`}>
      {Array.from({ length: 5 }, (_, index) => (
        <span key={index} className={`inline-block h-1.5 w-1.5 rounded-full ${index < filled ? color : 'bg-muted-foreground/20'}`} />
      ))}
    </span>
  );
}

/** What indexes the records now, wherever the selection is while choosing another. */
function InUse({ when }: { when: boolean }) {
  return when ? <StatusBadge tone="success">In use</StatusBadge> : null;
}

function Group({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="space-y-1.5">
      <div>
        <h3 className="text-sm font-medium">{title}</h3>
        {note && <p className="text-xs text-muted-foreground">{note}</p>}
      </div>
      <div className="-mx-2 space-y-0.5">{children}</div>
    </section>
  );
}

function Choice({ value, title, description, disabled }: { value: Option; title: ReactNode; description: ReactNode; disabled?: boolean }) {
  return (
    <ChoiceRow selection="radio" value={value} disabled={disabled} density="compact" surface="plain" className="flex items-start gap-2.5">
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs font-medium text-foreground">{title}</span>
        <span className="mt-0.5 block text-[11px] leading-normal text-muted-foreground">{description}</span>
      </span>
    </ChoiceRow>
  );
}

/** Indented to the option's text: padding, radio and gap. */
function Indented({ children }: { children: ReactNode }) {
  return <div className="pb-2 pl-8 pr-2 pt-1">{children}</div>;
}

function busy(status: SearchIndexStatus | undefined): boolean {
  if (!status) return true;
  const phase = status.install?.phase;
  return status.remaining !== null || phase === 'downloading' || phase === 'verifying' || (status.mode === 'keywords' && !status.install?.error && phase !== 'unsupported' && !status.team);
}

function SearchStatus({ status, retrying, onRetry }: { status: SearchIndexStatus; retrying: boolean; onRetry: () => void }) {
  const install = status.install;
  const downloading = install?.phase === 'downloading' || install?.phase === 'verifying';
  const failed = !!install?.error || (status.mode === 'meaning' && !!status.reason);
  if (status.mode === 'meaning') {
    return (
      <Card padding="lg" className="space-y-1.5" role="status">
        <p className="flex items-center gap-2 text-sm font-medium"><CheckCircle2 size={15} className="text-emerald-600 dark:text-emerald-400" aria-hidden />Search finds records by meaning and by keyword</p>
        <p className="text-xs text-muted-foreground">
          {status.remaining
            ? `Indexing with ${status.label}: ${count(status.remaining)} left. Records already indexed are searched by meaning now.`
            : `${count(status.indexed)} records indexed with ${status.label}. New and changed ones are indexed within seconds.`}
        </p>
        {failed && <Callout as="p" padding="sm" tone="warning" className="flex items-start gap-2"><AlertCircle size={13} className="mt-0.5 shrink-0" aria-hidden />{status.reason}</Callout>}
        {failed && <Button size="sm" variant="secondary" disabled={retrying} onClick={onRetry}>Try again</Button>}
      </Card>
    );
  }
  return (
    <Card padding="lg" className="space-y-2" role="status">
      <p className="flex items-center gap-2 text-sm font-medium">
        {downloading ? <Loader2 size={15} className="animate-spin text-muted-foreground" aria-hidden /> : <AlertCircle size={15} className="text-muted-foreground" aria-hidden />}
        Search finds records by keyword for now
      </p>
      <p className="text-xs text-muted-foreground">{status.reason}</p>
      {downloading && install && (
        <div className="space-y-1">
          <ProgressBar value={install.downloadedBytes} max={install.totalBytes} aria-label="Search model download" />
          <p className="text-[11px] text-muted-foreground">{install.phase === 'verifying' ? 'Checking the download' : `${mb(install.downloadedBytes)} of ${mb(install.totalBytes)}`}</p>
        </div>
      )}
      {failed && <Button size="sm" variant="secondary" disabled={retrying} onClick={onRetry}>Try again</Button>}
    </Card>
  );
}

function ServiceForm({ service: id, status, onSaved }: { service: ServiceId; status: SearchIndexStatus; onSaved: (status: SearchIndexStatus) => void }) {
  const service = SERVICES[id];
  const activeModel = status.choice.kind === 'service' && status.choice.service === id ? status.choice.model : null;
  const [model, setModel] = useState(activeModel ?? service.models[0].id);
  const [apiKey, setApiKey] = useState('');
  const hasKey = status.keys.services.includes(id);
  const save = useMutation(trpc.searchIndex.useService.mutationOptions({
    onSuccess: (next) => { setApiKey(''); onSaved(next); toast.success(`Search uses ${service.label} now. Indexing your records again.`); },
  }));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate({ service: id, model, ...(apiKey ? { apiKey } : {}) });
  };
  const unchanged = activeModel !== null && !apiKey.trim() && model === activeModel;
  return (
    <form onSubmit={submit} className="space-y-2" aria-label={`Use ${service.label}`}>
      <div className="grid grid-cols-1 gap-2 @lg:grid-cols-2">
        <Field
          id={`search-${id}-key`}
          label="API key"
          labelAction={<a className="text-[11px] underline" href={service.keyUrl} target="_blank" rel="noreferrer">Get a key</a>}
          type="password"
          autoComplete="off"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          placeholder={hasKey ? 'Saved. Enter a new one to replace it' : `Your ${service.label} key`}
        />
        {service.models.length > 1 && (
          <Select value={model} onValueChange={setModel}>
            <SelectField id={`search-${id}-model`} className="w-full" label="Model"><SelectValue /></SelectField>
            <SelectContent>{service.models.map((option) => <SelectItem key={option.id} value={option.id}>{option.label}</SelectItem>)}</SelectContent>
          </Select>
        )}
      </div>
      {save.error && <Callout as="p" padding="sm" tone="warning" role="alert" className="flex items-start gap-2"><AlertCircle size={13} className="mt-0.5 shrink-0" aria-hidden />{save.error.message}</Callout>}
      <Button type="submit" size="sm" variant={activeModel ? 'secondary' : 'primary'} disabled={save.isPending || (!apiKey.trim() && !hasKey) || unchanged}>
        {save.isPending ? `Checking ${service.label}…` : activeModel ? 'Save changes' : `Use ${service.label}`}
      </Button>
    </form>
  );
}

function CustomProviderForm({ status, onSaved }: { status: SearchIndexStatus; onSaved: (status: SearchIndexStatus) => void }) {
  const saved = status.custom;
  const [baseUrl, setBaseUrl] = useState(saved?.baseUrl ?? '');
  const [model, setModel] = useState(saved?.model ?? '');
  const [apiKey, setApiKey] = useState('');
  const save = useMutation(trpc.searchIndex.useCustom.mutationOptions({
    onSuccess: (next) => { setApiKey(''); onSaved(next); toast.success('Search uses this provider now. Indexing your records again.'); },
  }));
  const keepsKey = status.keys.custom && saved?.baseUrl === baseUrl.trim().replace(/\/+$/, '');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate({ baseUrl, model, ...(apiKey ? { apiKey } : keepsKey ? {} : { apiKey: null }) });
  };
  const active = status.choice.kind === 'custom';
  return (
    <form onSubmit={submit} className="space-y-2" aria-label="Another search provider">
      <div className="grid grid-cols-1 gap-2 @lg:grid-cols-2">
        <Field id="search-provider-url" label="Address" purpose="code" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="http://localhost:11434/v1" autoComplete="off" />
        <Field id="search-provider-model" label="Model" purpose="code" value={model} onChange={(e) => setModel(e.target.value)} placeholder="nomic-embed-text" autoComplete="off" />
        <Field
          id="search-provider-key"
          className="@lg:col-span-2"
          label="API key"
          type="password"
          autoComplete="off"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          placeholder={keepsKey ? 'Saved. Enter a new one to replace it' : 'Leave empty for a server on your network, like Ollama'}
        />
      </div>
      {save.error && <Callout as="p" padding="sm" tone="warning" role="alert" className="flex items-start gap-2"><AlertCircle size={13} className="mt-0.5 shrink-0" aria-hidden />{save.error.message}</Callout>}
      <Button type="submit" size="sm" variant={active ? 'secondary' : 'primary'} disabled={save.isPending || !baseUrl.trim() || !model.trim()}>
        {save.isPending ? 'Checking the provider…' : active ? 'Save changes' : 'Use this provider'}
      </Button>
    </form>
  );
}
