import { cn } from 'cn';
import type { ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { formError } from '@/lib/trpc';

/** Standard inline banner for query failures or warnings, with an optional retry/action button. */
export function QueryError({
  error,
  message,
  destructive = true,
  onRetry,
  retrying = false,
  action,
  className,
}: {
  error?: unknown;
  message?: string;
  destructive?: boolean;
  onRetry?: () => void;
  retrying?: boolean;
  action?: ReactNode;
  className?: string;
}) {
  const text = message ?? formError(error)?.message;
  if (!text) return null;
  return (
    <div
      role="alert"
      className={cn('flex items-center justify-between gap-4 rounded-lg border px-4 py-3 text-sm', className)}
    >
      <span className={destructive ? 'text-destructive' : undefined}>{text}</span>
      {action ??
        (onRetry && (
          <Button variant="outline" size="sm" disabled={retrying} onClick={onRetry}>
            重试
          </Button>
        ))}
    </div>
  );
}
