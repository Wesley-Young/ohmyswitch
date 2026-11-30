import { useState } from 'react';

import { ModelSummary } from '@/components/model-facts';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { Model } from '@/lib/models';

/**
 * Review how the provider's model list changed: pick new models to add and models no longer listed to remove.
 * Either way, the changes shown are not offered again.
 */
export function ModelChangesDialog({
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
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-lg" showCloseButton={!pending}>
        {open && <ModelChanges added={added} removed={removed} pending={pending} onConfirm={onConfirm} />}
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
        if (pending) return;
        onConfirm(
          added.filter((model) => adding.has(model.id)),
          removed.filter((model) => removing.has(model.id)).map((model) => model.id),
        );
      }}
    >
      <DialogHeader>
        <DialogTitle>模型变化</DialogTitle>
      </DialogHeader>
      <fieldset disabled={pending} className="grid min-w-0 gap-4">
        {added.length > 0 && (
          <ChangeList
            id="model-changes-added"
            label="加入新增的模型"
            models={added}
            selected={adding}
            disabled={pending}
            onChange={setAdding}
          />
        )}
        {removed.length > 0 && (
          <ChangeList
            id="model-changes-removed"
            label="移除已下架的模型"
            models={removed}
            selected={removing}
            disabled={pending}
            onChange={setRemoving}
          />
        )}
      </fieldset>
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
  disabled,
  onChange,
}: {
  id: string;
  /** What checking a model does, such as 「加入新增的模型」. */
  label: string;
  models: Model[];
  selected: ReadonlySet<string>;
  disabled: boolean;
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
            disabled={disabled}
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
              disabled={disabled}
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
