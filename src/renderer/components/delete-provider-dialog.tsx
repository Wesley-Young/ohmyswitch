import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';

import { useHarnessName } from '@/components/harness-feedback';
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
import { refreshProviders } from '@/lib/cache';
import { formError, type RouterOutputs, trpc } from '@/lib/trpc';

type Provider = RouterOutputs['providers']['list'][number];

export function DeleteProviderDialog({
  provider,
  open,
  onOpenChange,
  onDeleted,
}: {
  provider: Provider | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted?: () => void;
}) {
  const nameOf = useHarnessName();
  const applied = (provider?.harnesses ?? []).map(nameOf);
  const remove = useMutation(
    trpc.providers.delete.mutationOptions({
      onSuccess: async () => {
        // Refresh the list before navigating to `/providers` so ProvidersIndex never redirects back to the deleted id.
        await refreshProviders();
        onOpenChange(false);
        toast.success(`已删除「${provider?.name}」`);
        onDeleted?.();
      },
      onError: (error) => toast.error(formError(error)?.message),
    }),
  );
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!remove.isPending) onOpenChange(next);
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>删除「{provider?.name}」？</AlertDialogTitle>
          <AlertDialogDescription>
            {applied.length
              ? `会同时从 ${applied.join('、')} 的配置中移除。`
              : '只从 ohmyswitch 中删除，不会改动各 Harness 的配置文件。'}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={remove.isPending}>取消</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={!provider || remove.isPending}
            onClick={() => provider && remove.mutate({ providerId: provider.id })}
          >
            {remove.isPending ? '正在删除…' : '删除'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
