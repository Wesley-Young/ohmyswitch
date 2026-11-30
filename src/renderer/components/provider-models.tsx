import { useMutation, useQuery } from '@tanstack/react-query';
import { cn } from 'cn';
import { Brain, FileText, ImageIcon, MoreHorizontal, RefreshCw, Trash2, WrenchOff } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { toast } from 'sonner';

import { useHarnessFeedback } from '@/components/harness-feedback';
import { ModelDetailsDialog } from '@/components/model-details-dialog';
import { ModelEditDialog } from '@/components/model-edit-dialog';
import { ModelTitle, TokenLimits } from '@/components/model-meta';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Empty, EmptyContent, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Input } from '@/components/ui/input';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { refreshFetchedModels, refreshProviders } from '@/lib/cache';
import {
  applyModelOverride,
  formatTokens,
  inputLabels,
  type Model,
  type ModelInput,
  type ModelOverride,
  modelFieldLabels,
  optionalInputs,
} from '@/lib/models';
import { formError, trpc } from '@/lib/trpc';

/**
 * The provider's models on its page. Each change is saved right away and rewrites the harnesses the provider is
 * applied to, like the switches in 应用到.
 */
export function ProviderModels({
  providerId,
  providerName,
  models,
  effectiveModels,
  modelOverrides,
  globalModelOverrides,
}: {
  providerId: string;
  providerName: string;
  models: Model[];
  effectiveModels: Model[];
  modelOverrides: Record<string, ModelOverride>;
  globalModelOverrides: Record<string, ModelOverride>;
}) {
  const report = useHarnessFeedback();
  const [editing, setEditing] = useState<Model>();
  const [editOpen, setEditOpen] = useState(false);
  const [detailsId, setDetailsId] = useState<string>();
  const [picking, setPicking] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const effectiveById = useMemo(() => new Map(effectiveModels.map((model) => [model.id, model])), [effectiveModels]);
  const modelsById = useMemo(() => new Map(models.map((model) => [model.id, model])), [models]);

  // Checked in the background to offer what changed; failures are not shown, since nothing was asked for.
  const remote = useQuery(
    trpc.providers.modelChanges.queryOptions({ providerId }, { enabled: models.length > 0, retry: false }),
  );
  const changes = remote.data ?? { added: [], removed: [] };
  const changeCount = changes.added.length + changes.removed.length;

  const fetchModels = useMutation(
    trpc.providers.fetchModels.mutationOptions({
      onSuccess: ({ metadataError }) => {
        if (metadataError) toast.warning(`未能补全模型信息：${metadataError}`);
        void refreshFetchedModels(providerId);
        setPicking(true);
      },
    }),
  );
  const reviewModels = useMutation(
    trpc.providers.reviewModels.mutationOptions({
      onSuccess: async (saved, { add, remove }) => {
        await refreshProviders();
        setReviewing(false);
        if (!add.length && !remove.length) toast.success('已忽略模型变化');
        else report(reviewMessage(add.length, remove.length), saved);
      },
      onError: (error) => toast.error(formError(error)?.message),
    }),
  );
  const pickModels = useMutation(
    trpc.providers.pickModels.mutationOptions({
      onSuccess: async (saved) => {
        await refreshProviders();
        report(`已保存 ${saved.modelCount} 个模型`, saved);
      },
      onError: (error) => toast.error(formError(error)?.message),
    }),
  );
  const setModels = useMutation(
    trpc.providers.setModels.mutationOptions({
      onSuccess: () => refreshProviders(),
      onError: (error) => toast.error(formError(error)?.message),
    }),
  );
  const setOverride = useMutation(
    trpc.providers.setProviderModelOverride.mutationOptions({
      onSuccess: async (saved, { modelId, override }) => {
        await refreshProviders();
        // Editing starts from the details dialog, so it returns there, once it shows the saved values.
        setEditOpen(false);
        setDetailsId(modelId);
        report(Object.keys(override).length ? '已保存供应商覆盖' : '已恢复继承', saved);
      },
    }),
  );
  const syncModels = useMutation(
    trpc.providers.syncModels.mutationOptions({
      onSuccess: async (saved) => {
        await refreshProviders();
        const synced = saved.modelCount - saved.unmatched;
        if (!synced) toast.warning('models.dev 中没有这些模型的信息');
        else
          report(
            saved.unmatched
              ? `已从 models.dev 更新 ${synced} 个模型，${saved.unmatched} 个未找到`
              : `已从 models.dev 更新 ${synced} 个模型`,
            saved,
          );
      },
      onError: (error) => toast.error(formError(error)?.message),
    }),
  );
  const pending =
    fetchModels.isPending ||
    pickModels.isPending ||
    setModels.isPending ||
    setOverride.isPending ||
    syncModels.isPending ||
    reviewModels.isPending;

  const save = (next: Model[], message: string, undo?: Model[]) =>
    setModels.mutate(
      { providerId, models: next },
      {
        onSuccess: (saved) =>
          report(
            message,
            saved,
            undo && {
              action: {
                label: '撤销',
                onClick: () =>
                  setModels.mutate(
                    { providerId, models: undo },
                    { onSuccess: (restored) => report('已撤销', restored) },
                  ),
              },
            },
          ),
      },
    );

  const pickButton = (
    <Button variant="outline" size="sm" disabled={pending} onClick={() => fetchModels.mutate({ providerId })}>
      {fetchModels.isPending ? '正在获取…' : '选择模型…'}
    </Button>
  );

  return (
    <section className="grid gap-3" aria-labelledby="provider-models-title">
      <div className="flex h-7 items-center justify-between gap-2">
        <h2 id="provider-models-title" className="text-sm font-medium">
          模型{models.length > 0 && <span className="ml-1.5 text-muted-foreground">{models.length}</span>}
        </h2>
        {models.length > 0 && (
          <div className="flex shrink-0 items-center gap-1">
            {changeCount > 0 && (
              <Button variant="secondary" size="sm" disabled={pending} onClick={() => setReviewing(true)}>
                {changesLabel(changes.added.length, changes.removed.length)}
              </Button>
            )}
            {pickButton}
            <DropdownMenu>
              <DropdownMenuTrigger
                disabled={pending}
                render={<Button variant="ghost" size="icon-sm" aria-label="更多模型操作" />}
              >
                <MoreHorizontal />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => syncModels.mutate({ providerId })}>
                  <RefreshCw />
                  更新基础信息
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </div>
      {fetchModels.error && (
        <p role="alert" className="text-sm text-destructive">
          {formError(fetchModels.error)?.message}
        </p>
      )}
      {models.length ? (
        <ul className="divide-y rounded-lg border bg-card">
          {models.map((model) => {
            const effective = effectiveById.get(model.id) ?? model;
            return (
              <li key={model.id} className="flex items-center gap-4 py-2.5 pr-2 pl-4">
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <ModelTitle model={effective} onOpen={() => setDetailsId(model.id)} />
                  {Object.hasOwn(globalModelOverrides, model.id) && (
                    <Badge variant="outline" title={overrideFields(globalModelOverrides[model.id])}>
                      全局覆盖
                    </Badge>
                  )}
                  {Object.hasOwn(modelOverrides, model.id) && (
                    <Badge variant="secondary" title={overrideFields(modelOverrides[model.id])}>
                      供应商覆盖
                    </Badge>
                  )}
                </div>
                <ModelFacts model={effective} />
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="text-destructive hover:bg-destructive/10 hover:text-destructive dark:hover:bg-destructive/20"
                  aria-label={`移除 ${model.id}`}
                  disabled={pending}
                  onClick={() =>
                    save(
                      models.filter((item) => item.id !== model.id),
                      `已移除 ${model.id}`,
                      models,
                    )
                  }
                >
                  <Trash2 />
                </Button>
              </li>
            );
          })}
        </ul>
      ) : (
        <Empty className="border py-8">
          <EmptyHeader>
            <EmptyTitle className="text-sm">尚未配置模型</EmptyTitle>
          </EmptyHeader>
          <EmptyContent>{pickButton}</EmptyContent>
        </Empty>
      )}
      <ModelDetailsDialog
        model={detailsId ? modelsById.get(detailsId) : undefined}
        effective={detailsId ? effectiveById.get(detailsId) : undefined}
        globalOverride={
          detailsId && Object.hasOwn(globalModelOverrides, detailsId) ? globalModelOverrides[detailsId] : {}
        }
        providerOverride={detailsId && Object.hasOwn(modelOverrides, detailsId) ? modelOverrides[detailsId] : {}}
        open={detailsId !== undefined}
        onOpenChange={(open) => {
          if (!open) setDetailsId(undefined);
        }}
        editDisabled={pending}
        onEdit={(model) => {
          setDetailsId(undefined);
          setOverride.reset();
          setEditing(model);
          setEditOpen(true);
        }}
      />
      <ModelEditDialog
        model={
          editing && modelsById.has(editing.id)
            ? applyModelOverride(
                modelsById.get(editing.id) as Model,
                Object.hasOwn(globalModelOverrides, editing.id) ? globalModelOverrides[editing.id] : undefined,
              )
            : undefined
        }
        override={editing && Object.hasOwn(modelOverrides, editing.id) ? modelOverrides[editing.id] : {}}
        open={editOpen}
        pending={setOverride.isPending}
        error={setOverride.error ? formError(setOverride.error)?.message : undefined}
        onOpenChange={(open) => {
          setEditOpen(open);
          if (!open && editing) setDetailsId(editing.id);
        }}
        onSave={(override) => {
          if (editing) setOverride.mutate({ providerId, modelId: editing.id, override });
        }}
      />
      <ModelChangesDialog
        open={reviewing}
        onOpenChange={setReviewing}
        added={changes.added}
        removed={changes.removed}
        pending={reviewModels.isPending}
        onConfirm={(add, remove) =>
          reviewModels.mutate({
            providerId,
            add,
            remove,
            listed: (remote.data?.listed ?? []).map((model) => model.id),
          })
        }
      />
      <ModelPickerDialog
        title={`从 ${providerName} 选择模型`}
        open={picking}
        onOpenChange={setPicking}
        remote={fetchModels.data?.models ?? []}
        current={models}
        onConfirm={(selected) => pickModels.mutate({ providerId, listed: fetchModels.data?.models ?? [], selected })}
      />
    </section>
  );
}

/**
 * A model's capabilities and token limits as fixed-width columns, so they line up from row to row. Every slot is
 * always rendered; a missing tool call slot stays empty, since nearly every model supports it.
 */
function ModelFacts({ model, compact = false }: { model: Model; compact?: boolean }) {
  const supports = (input: ModelInput) => (model.input === undefined ? undefined : model.input.includes(input));
  return (
    <span
      className={cn(
        'flex shrink-0',
        compact
          ? 'flex-col items-end gap-1 @max-[350px]:flex-row @max-[350px]:items-center @max-[350px]:gap-3'
          : 'items-center gap-4',
      )}
    >
      <span className="flex items-center gap-2">
        {model.toolCall === false ? (
          <Fact label="不支持工具调用" className="text-destructive">
            <WrenchOff />
          </Fact>
        ) : (
          !compact && <span className="size-4" />
        )}
        <Capability label={modelFieldLabels.reasoning} value={model.reasoning}>
          <Brain />
        </Capability>
        <Capability label="图片输入" value={supports('image')}>
          <ImageIcon />
        </Capability>
        <Capability label=" PDF 输入" /* manual pan-gu */ value={supports('pdf')}>
          <FileText />
        </Capability>
      </span>
      <TokenLimits contextWindow={model.contextWindow} maxOutput={model.maxOutput} compact={compact} />
    </span>
  );
}

function Capability({ label, value, children }: { label: string; value: boolean | undefined; children: ReactNode }) {
  return (
    <Fact
      label={value === undefined ? `${label}：未知` : `${value ? '支持' : '不支持'}${label}`}
      className={value ? 'text-muted-foreground' : 'text-muted-foreground/30'}
    >
      {children}
    </Fact>
  );
}

/** A compact fact whose meaning is given by its tooltip and accessible name. */
function Fact({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <Tooltip>
      {/* A hint, not an action: it stays light over the list. */}
      <TooltipTrigger
        render={<span role="img" aria-label={label} />}
        className={cn('flex items-center [&_svg]:size-4', className)}
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/** A model's name, id and known metadata, for pickers. */
export function ModelSummary({ model }: { model: Model }) {
  const facts = [
    model.contextWindow && `上下文 ${formatTokens(model.contextWindow)}`,
    model.maxOutput && `输出 ${formatTokens(model.maxOutput)}`,
    model.reasoning && '推理',
    ...optionalInputs.filter((input) => model.input?.includes(input)).map((input) => inputLabels[input]),
  ].filter((fact): fact is string => Boolean(fact));

  return (
    <div className="min-w-0 flex-1">
      <ModelTitle model={model} />
      {(facts.length > 0 || model.toolCall === false) && (
        <div className="mt-1 flex flex-wrap gap-1">
          {facts.map((fact) => (
            <Badge key={fact} variant="outline" className="font-normal text-muted-foreground">
              {fact}
            </Badge>
          ))}
          {model.toolCall === false && (
            <Badge variant="outline" className="font-normal text-destructive">
              不支持工具调用
            </Badge>
          )}
        </div>
      )}
    </div>
  );
}

/** Choose which of the provider's models to keep, by id. Models the provider no longer lists are left untouched. */
export function ModelPickerDialog({
  title,
  open,
  onOpenChange,
  remote,
  current,
  onConfirm,
}: {
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  remote: Model[];
  current: Model[];
  onConfirm: (selected: string[]) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <ModelPicker
          title={title}
          remote={remote}
          current={current}
          onConfirm={(selected) => {
            onConfirm(selected);
            onOpenChange(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

/** Mounted only while the dialog is open, so the selection starts from the current list every time. */
function ModelPicker({
  title,
  remote,
  current,
  onConfirm,
}: {
  title: string;
  remote: Model[];
  current: Model[];
  onConfirm: (selected: string[]) => void;
}) {
  const [query, setQuery] = useState('');
  // With no models yet, start from everything the provider offers; otherwise from what is already kept.
  const [selected, setSelected] = useState(
    () => new Set(current.length ? current.map((model) => model.id) : remote.map((model) => model.id)),
  );
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return remote;
    return remote.filter((model) => `${model.id} ${model.name ?? ''}`.toLowerCase().includes(needle));
  }, [remote, query]);
  const selectedCount = remote.filter((model) => selected.has(model.id)).length;
  const visibleSelected = visible.filter((model) => selected.has(model.id)).length;

  const toggle = (ids: string[], checked: boolean) =>
    setSelected((previous) => {
      const next = new Set(previous);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  // How the choice merges with the saved models is up to the service (`pickModels`).
  const confirm = () => onConfirm(remote.filter((model) => selected.has(model.id)).map((model) => model.id));

  return (
    <form
      noValidate
      className="grid min-w-0 gap-4"
      onSubmit={(event) => {
        // The dialog is portaled, but React still bubbles submit through the component tree; keep it here.
        event.preventDefault();
        event.stopPropagation();
        confirm();
      }}
    >
      <DialogHeader>
        <DialogTitle className="truncate">{title}</DialogTitle>
      </DialogHeader>
      <Input
        type="search"
        placeholder="搜索模型"
        aria-label="搜索模型"
        className="font-mono"
        value={query}
        autoFocus
        onChange={(event) => setQuery(event.target.value)}
      />
      <div className="grid gap-2">
        <div className="flex items-center justify-between gap-2 px-3 text-sm">
          <div className="flex items-center gap-3">
            <Checkbox
              id="model-picker-all"
              checked={visible.length > 0 && visibleSelected === visible.length}
              indeterminate={visibleSelected > 0 && visibleSelected < visible.length}
              disabled={!visible.length}
              onCheckedChange={(checked) =>
                toggle(
                  visible.map((model) => model.id),
                  checked,
                )
              }
            />
            <label htmlFor="model-picker-all">全选</label>
          </div>
          <span className="text-xs text-muted-foreground tabular-nums">
            已选 {selectedCount} / {remote.length}
          </span>
        </div>
        <ul className="@container max-h-80 divide-y overflow-y-auto rounded-lg border">
          {visible.map((model, index) => (
            <li key={model.id} className="flex items-center gap-3 pl-3 hover:bg-muted/50">
              <Checkbox
                id={`model-picker-${index}`}
                checked={selected.has(model.id)}
                onCheckedChange={(checked) => toggle([model.id], checked)}
              />
              <label
                htmlFor={`model-picker-${index}`}
                className="grid min-w-0 flex-1 cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-2.5 pr-3 @max-[350px]:grid-cols-1"
              >
                <ModelTitle model={model} stacked />
                <ModelFacts model={model} compact />
              </label>
            </li>
          ))}
          {!visible.length && <li className="px-3 py-8 text-center text-sm text-muted-foreground">没有匹配的模型</li>}
        </ul>
      </div>
      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" />}>取消</DialogClose>
        <Button type="submit">确定</Button>
      </DialogFooter>
    </form>
  );
}

/** The button that opens the review: what changed, in a few words. */
function changesLabel(added: number, removed: number) {
  if (added && removed) return `${added} 个新模型，${removed} 个已下架`;
  return added ? `${added} 个新模型` : `${removed} 个模型已下架`;
}

function reviewMessage(added: number, removed: number) {
  if (added && removed) return `已加入 ${added} 个模型，移除 ${removed} 个`;
  return added ? `已加入 ${added} 个模型` : `已移除 ${removed} 个模型`;
}

/**
 * Review how the provider's model list changed: pick new models to add and models no longer listed to remove.
 * Either way, the changes shown are not offered again.
 */
function ModelChangesDialog({
  open,
  onOpenChange,
  added,
  removed,
  pending,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  added: Model[];
  removed: Model[];
  pending: boolean;
  onConfirm: (add: Model[], remove: string[]) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <ModelChanges added={added} removed={removed} pending={pending} onConfirm={onConfirm} />
      </DialogContent>
    </Dialog>
  );
}

/** Mounted only while the dialog is open: new models start unchecked, models no longer listed start checked. */
function ModelChanges({
  added,
  removed,
  pending,
  onConfirm,
}: {
  added: Model[];
  removed: Model[];
  pending: boolean;
  onConfirm: (add: Model[], remove: string[]) => void;
}) {
  const [adding, setAdding] = useState(() => new Set<string>());
  const [removing, setRemoving] = useState(() => new Set(removed.map((model) => model.id)));

  return (
    <form
      noValidate
      className="grid min-w-0 gap-4"
      onSubmit={(event) => {
        // The dialog is portaled, but React still bubbles submit through the component tree; keep it here.
        event.preventDefault();
        event.stopPropagation();
        onConfirm(
          added.filter((model) => adding.has(model.id)),
          removed.filter((model) => removing.has(model.id)).map((model) => model.id),
        );
      }}
    >
      <DialogHeader>
        <DialogTitle>模型变化</DialogTitle>
      </DialogHeader>
      {added.length > 0 && (
        <ChangeList
          id="model-changes-added"
          label="加入新增的模型"
          models={added}
          selected={adding}
          onChange={setAdding}
        />
      )}
      {removed.length > 0 && (
        <ChangeList
          id="model-changes-removed"
          label="移除已下架的模型"
          models={removed}
          selected={removing}
          onChange={setRemoving}
        />
      )}
      <DialogFooter>
        <Button type="button" variant="outline" disabled={pending} onClick={() => onConfirm([], [])}>
          忽略
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? '正在保存…' : '确定'}
        </Button>
      </DialogFooter>
    </form>
  );
}

function ChangeList({
  id,
  label,
  models,
  selected,
  onChange,
}: {
  id: string;
  /** What checking a model does, such as 「加入新增的模型」. */
  label: string;
  models: Model[];
  selected: ReadonlySet<string>;
  onChange: (selected: Set<string>) => void;
}) {
  const count = models.filter((model) => selected.has(model.id)).length;
  const toggle = (ids: string[], checked: boolean) => {
    const next = new Set(selected);
    for (const modelId of ids) {
      if (checked) next.add(modelId);
      else next.delete(modelId);
    }
    onChange(next);
  };

  return (
    <div className="grid gap-2">
      <div className="flex items-center justify-between gap-2 px-3 text-sm">
        <div className="flex items-center gap-3">
          <Checkbox
            id={`${id}-all`}
            checked={count === models.length}
            indeterminate={count > 0 && count < models.length}
            onCheckedChange={(checked) =>
              toggle(
                models.map((model) => model.id),
                checked,
              )
            }
          />
          <label htmlFor={`${id}-all`}>{label}</label>
        </div>
        <span className="text-xs text-muted-foreground tabular-nums">
          已选 {count} / {models.length}
        </span>
      </div>
      <ul className="max-h-56 divide-y overflow-y-auto rounded-lg border">
        {models.map((model, index) => (
          <li key={model.id} className="flex items-center gap-3 pl-3 hover:bg-muted/50">
            <Checkbox
              id={`${id}-${index}`}
              checked={selected.has(model.id)}
              onCheckedChange={(checked) => toggle([model.id], checked)}
            />
            <label
              htmlFor={`${id}-${index}`}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 py-2 pr-3"
            >
              <ModelSummary model={model} />
            </label>
          </li>
        ))}
      </ul>
    </div>
  );
}

function overrideFields(override: ModelOverride) {
  return (Object.keys(override) as (keyof ModelOverride)[]).map((key) => modelFieldLabels[key]).join('、');
}
