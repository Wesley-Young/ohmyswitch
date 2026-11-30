import { useMutation, useQuery } from '@tanstack/react-query';
import { MoreHorizontal, RefreshCw, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';

import { useHarnessFeedback } from '@/components/harness-feedback';
import { ModelChangesDialog } from '@/components/model-changes-dialog';
import { ModelDetailsDialog } from '@/components/model-details-dialog';
import { ModelEditDialog } from '@/components/model-edit-dialog';
import { ModelFacts } from '@/components/model-facts';
import { ModelTitle } from '@/components/model-meta';
import { ModelPickerDialog } from '@/components/model-picker-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Empty, EmptyContent, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { refreshFetchedModels, refreshProviders } from '@/lib/cache';
import { applyModelOverride, type Model, type ModelOverride, modelFieldLabels } from '@/lib/models';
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
  const [detailsOpen, setDetailsOpen] = useState(false);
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
        setPicking(false);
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
        setDetailsOpen(true);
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
                  <ModelTitle
                    model={effective}
                    onOpen={() => {
                      setDetailsId(model.id);
                      setDetailsOpen(true);
                    }}
                  />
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
        open={detailsOpen}
        onOpenChange={setDetailsOpen}
        editDisabled={pending}
        onEdit={(model) => {
          setDetailsOpen(false);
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
          if (!open && editing) {
            setDetailsId(editing.id);
            setDetailsOpen(true);
          }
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
        pending={pickModels.isPending}
        onOpenChange={setPicking}
        remote={fetchModels.data?.models ?? []}
        current={models}
        onConfirm={(selected) => pickModels.mutate({ providerId, listed: fetchModels.data?.models ?? [], selected })}
      />
    </section>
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

function overrideFields(override: ModelOverride) {
  return (Object.keys(override) as (keyof ModelOverride)[]).map((key) => modelFieldLabels[key]).join('、');
}
