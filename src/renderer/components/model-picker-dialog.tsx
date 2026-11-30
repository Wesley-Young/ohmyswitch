import { useMemo, useState } from 'react';

import { ModelFacts } from '@/components/model-facts';
import { ModelTitle } from '@/components/model-meta';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import type { Model } from '@/lib/models';

/** Choose which of the provider's models to keep, by id. Models the provider no longer lists are left untouched. */
export function ModelPickerDialog({
  title,
  open,
  pending,
  onOpenChange,
  remote,
  current,
  onConfirm,
}: {
  title: string;
  open: boolean;
  pending: boolean;
  onOpenChange: (open: boolean) => void;
  remote: Model[];
  current: Model[];
  onConfirm: (selected: string[]) => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-lg" showCloseButton={!pending}>
        {open && (
          <ModelPicker title={title} remote={remote} current={current} pending={pending} onConfirm={onConfirm} />
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Mounted only while the dialog is open, so the selection starts from the current list every time. */
function ModelPicker({
  title,
  remote,
  current,
  pending,
  onConfirm,
}: {
  title: string;
  remote: Model[];
  current: Model[];
  pending: boolean;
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
        if (!pending) confirm();
      }}
    >
      <DialogHeader>
        <DialogTitle className="truncate">{title}</DialogTitle>
      </DialogHeader>
      <fieldset disabled={pending} className="grid min-w-0 gap-4">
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
                disabled={pending || !visible.length}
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
                  disabled={pending}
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
      </fieldset>
      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" disabled={pending} />}>取消</DialogClose>
        <Button type="submit" disabled={pending}>
          {pending ? '正在保存…' : '确定'}
        </Button>
      </DialogFooter>
    </form>
  );
}
