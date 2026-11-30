import { cn } from 'cn';
import { Brain, FileText, ImageIcon, WrenchOff } from 'lucide-react';
import type { ReactNode } from 'react';

import { ModelTitle, TokenLimits } from '@/components/model-meta';
import { Badge } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { formatTokens, inputLabels, type Model, type ModelInput, modelFieldLabels, optionalInputs } from '@/lib/models';

/**
 * A model's capabilities and token limits as fixed-width columns, so they line up from row to row. Every slot is
 * always rendered; a missing tool call slot stays empty, since nearly every model supports it.
 */
export function ModelFacts({ model, compact = false }: { model: Model; compact?: boolean }) {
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
