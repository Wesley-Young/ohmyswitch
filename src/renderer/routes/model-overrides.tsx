import { Autocomplete } from '@base-ui/react/autocomplete';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ChevronDown, Plus, Settings2, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import { useHarnessName } from '@/components/harness-feedback';
import { ModelTitle } from '@/components/model-meta';
import { ModelOverrideFields } from '@/components/model-override-fields';
import { PageContent, PageHeader } from '@/components/page';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { refreshProviders } from '@/lib/cache';
import { buildModelOverride, formatTokens, type ModelOverride, modelFieldLabels } from '@/lib/models';
import { formError, trpc } from '@/lib/trpc';

type OverrideSyncResult = {
  affected: number;
  failures: { providerName: string; harnessId: string; message: string }[];
};

export default function ModelOverrides() {
  const harnessName = useHarnessName();
  const [editOpen, setEditOpen] = useState(false);
  const [editingId, setEditingId] = useState<string>();
  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const [context, setContext] = useState('');
  const [output, setOutput] = useState('');
  const [validationError, setValidationError] = useState('');
  const [removingId, setRemovingId] = useState<string>();
  const [removeOpen, setRemoveOpen] = useState(false);

  const overrides = useQuery(trpc.providers.modelOverrides.queryOptions());
  const baseModels = useQuery(trpc.providers.baseModels.queryOptions(undefined, { enabled: editOpen }));

  const finish = async (action: '保存' | '删除', result: OverrideSyncResult) => {
    await refreshProviders();
    if (result.failures.length) {
      const details = result.failures
        .map((item) => `${item.providerName} / ${harnessName(item.harnessId)}：${item.message}`)
        .join('；');
      toast.warning(`已${action}，但部分配置未更新：${details}`);
    } else {
      toast.success(`已${action}全局覆盖`);
    }
  };

  const set = useMutation(
    trpc.providers.setModelOverride.mutationOptions({
      onSuccess: async (result) => {
        setEditOpen(false);
        await finish('保存', result);
      },
    }),
  );

  const remove = useMutation(
    trpc.providers.removeModelOverride.mutationOptions({
      onSuccess: async (result) => {
        setRemoveOpen(false);
        await finish('删除', result);
      },
      onError: (error) => toast.error(formError(error)?.message),
    }),
  );

  const openEditor = (key?: string) => {
    const value: ModelOverride | undefined =
      key && overrides.data && Object.hasOwn(overrides.data, key) ? overrides.data[key] : undefined;
    set.reset();
    setEditingId(key);
    setId(key ?? '');
    setName(value?.name ?? '');
    setContext(value?.contextWindow?.toString() ?? '');
    setOutput(value?.maxOutput?.toString() ?? '');
    setValidationError('');
    setEditOpen(true);
  };

  const targetId = editingId ?? id.trim();
  const duplicateId = editingId === undefined && targetId.length > 0 && Object.hasOwn(overrides.data ?? {}, targetId);
  const submitError = validationError || (set.error ? formError(set.error)?.message : undefined);

  return (
    <>
      <PageHeader
        title="模型信息覆盖"
        actions={
          <Button disabled={overrides.isPending || overrides.isError} onClick={() => openEditor()}>
            <Plus data-icon="inline-start" />
            添加覆盖
          </Button>
        }
      />
      <PageContent>
        {overrides.isPending ? (
          <Skeleton className="h-32 w-full rounded-lg" />
        ) : overrides.isError ? (
          <div className="flex items-center justify-between gap-4 rounded-lg border px-4 py-3 text-sm">
            <span className="text-destructive">{formError(overrides.error)?.message}</span>
            <Button variant="outline" size="sm" onClick={() => void overrides.refetch()}>
              重试
            </Button>
          </div>
        ) : Object.keys(overrides.data).length ? (
          <div className="overflow-hidden rounded-lg border bg-card">
            {/* Every override has the same three fields, so they line up as columns. */}
            <table className="w-full table-fixed text-sm">
              <thead className="border-b bg-muted/50 text-xs text-muted-foreground">
                <tr>
                  <th className="py-2 pl-4 text-left font-normal">模型 ID</th>
                  <th className="w-[26%] py-2 pl-4 text-left font-normal">{modelFieldLabels.name}</th>
                  <th className="w-[18%] py-2 pl-4 text-left font-normal">{modelFieldLabels.contextWindow}</th>
                  <th className="w-[18%] py-2 pl-4 text-left font-normal">{modelFieldLabels.maxOutput}</th>
                  <th className="w-12">
                    <span className="sr-only">操作</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {Object.entries(overrides.data)
                  .sort(([a], [b]) => a.localeCompare(b))
                  .map(([key, value]) => (
                    <tr key={key}>
                      <td className="py-2.5 pl-4">
                        <ModelTitle model={{ id: key }} onOpen={() => openEditor(key)} />
                      </td>
                      <td className="py-2.5 pl-4">
                        {value.name ? (
                          <div className="truncate" title={value.name}>
                            {value.name}
                          </div>
                        ) : (
                          <Unset />
                        )}
                      </td>
                      <td className="py-2.5 pl-4">
                        {value.contextWindow ? <Tokens value={value.contextWindow} /> : <Unset />}
                      </td>
                      <td className="py-2.5 pl-4">
                        {value.maxOutput ? <Tokens value={value.maxOutput} /> : <Unset />}
                      </td>
                      <td className="py-1.5 pr-2 text-right">
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className="text-destructive hover:bg-destructive/10 hover:text-destructive dark:hover:bg-destructive/20"
                          aria-label={`删除 ${key} 的覆盖`}
                          disabled={remove.isPending || set.isPending}
                          onClick={() => {
                            setRemovingId(key);
                            setRemoveOpen(true);
                          }}
                        >
                          <Trash2 />
                        </Button>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty className="border py-16">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Settings2 />
              </EmptyMedia>
              <EmptyTitle>尚无模型信息覆盖</EmptyTitle>
            </EmptyHeader>
          </Empty>
        )}
      </PageContent>
      <Dialog
        open={editOpen}
        onOpenChange={(next) => {
          if (!set.isPending) setEditOpen(next);
        }}
      >
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg"
          showCloseButton={!set.isPending}
        >
          <DialogHeader className="pr-6">
            <DialogTitle>{editingId ? `覆盖 ${editingId} 模型信息` : '添加全局覆盖'}</DialogTitle>
          </DialogHeader>
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (set.isPending || duplicateId) return;
              if (!targetId || targetId.length > 256) {
                setValidationError('请填写模型 ID，最多 256 个字符');
                return;
              }
              const parsed = buildModelOverride({ name, context, output });
              if ('error' in parsed) {
                setValidationError(parsed.error);
                return;
              }
              if (!Object.keys(parsed.override).length) {
                setValidationError('请至少填写一项覆盖信息');
                return;
              }
              setValidationError('');
              set.mutate({ modelId: targetId, override: parsed.override });
            }}
          >
            <fieldset disabled={set.isPending} className="grid min-w-0 gap-3">
              {editingId === undefined && (
                <Field data-invalid={duplicateId}>
                  <FieldLabel htmlFor="override-id">模型 ID</FieldLabel>
                  <Autocomplete.Root
                    items={(baseModels.data ?? [])
                      .map((model) => model.id)
                      .filter((modelId) => !Object.hasOwn(overrides.data ?? {}, modelId))}
                    value={id}
                    onValueChange={setId}
                    openOnInputClick
                  >
                    <Autocomplete.InputGroup className="relative">
                      <Autocomplete.Input
                        render={<Input />}
                        id="override-id"
                        aria-invalid={duplicateId}
                        aria-describedby={duplicateId ? 'override-id-duplicate' : undefined}
                        maxLength={256}
                        autoFocus
                        className="pr-9 font-mono"
                      />
                      <Autocomplete.Trigger
                        render={<Button type="button" variant="ghost" size="icon-xs" />}
                        className="absolute top-1/2 right-1 -translate-y-1/2"
                        aria-label="显示模型列表"
                      >
                        <ChevronDown />
                      </Autocomplete.Trigger>
                    </Autocomplete.InputGroup>
                    <Autocomplete.Portal>
                      <Autocomplete.Positioner sideOffset={6} className="isolate z-50">
                        <Autocomplete.Popup className="relative max-h-(--available-height) w-(--anchor-width) max-w-(--available-width) overflow-hidden rounded-lg bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10">
                          <Autocomplete.Empty>
                            <div className="p-2 text-sm text-muted-foreground">
                              {baseModels.isPending
                                ? '正在加载模型…'
                                : baseModels.isError
                                  ? '无法加载模型，可以手动输入'
                                  : '没有匹配的模型，可直接输入'}
                            </div>
                          </Autocomplete.Empty>
                          <Autocomplete.List className="max-h-[min(18rem,var(--available-height))] overflow-y-auto overscroll-contain p-1">
                            {(model: string) => (
                              <Autocomplete.Item
                                key={model}
                                value={model}
                                className="truncate rounded-md px-2 py-1.5 font-mono text-sm outline-none select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                              >
                                {model}
                              </Autocomplete.Item>
                            )}
                          </Autocomplete.List>
                        </Autocomplete.Popup>
                      </Autocomplete.Positioner>
                    </Autocomplete.Portal>
                  </Autocomplete.Root>
                  {duplicateId && (
                    <p id="override-id-duplicate" role="alert" className="text-sm text-destructive">
                      该模型已有覆盖，请在列表中修改。
                    </p>
                  )}
                </Field>
              )}
              <ModelOverrideFields
                name={name}
                context={context}
                output={output}
                onNameChange={setName}
                onContextChange={setContext}
                onOutputChange={setOutput}
                inherited={baseModels.data?.find((model) => model.id === targetId)}
                autoFocus={editingId !== undefined}
              />
            </fieldset>
            {submitError && (
              <p role="alert" className="text-sm text-destructive">
                {submitError}
              </p>
            )}
            <DialogFooter>
              <DialogClose render={<Button type="button" variant="outline" disabled={set.isPending} />}>
                取消
              </DialogClose>
              <Button type="submit" disabled={duplicateId || set.isPending || remove.isPending}>
                {set.isPending ? '保存中…' : '保存'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <AlertDialog
        open={removeOpen}
        onOpenChange={(next) => {
          if (!remove.isPending) setRemoveOpen(next);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除模型信息覆盖？</AlertDialogTitle>
            <AlertDialogDescription>
              删除后，<span className="font-mono">{removingId}</span> 将恢复使用各供应商保存的模型信息。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={remove.isPending}>取消</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={!removingId || remove.isPending}
              onClick={() => removingId && remove.mutate({ modelId: removingId })}
            >
              {remove.isPending ? '删除中…' : '删除'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function Tokens({ value }: { value: number }) {
  return <span className="font-mono tabular-nums">{formatTokens(value)}</span>;
}

/** A field the override leaves to each provider's own value. */
function Unset() {
  return <span className="text-muted-foreground">未覆盖</span>;
}
