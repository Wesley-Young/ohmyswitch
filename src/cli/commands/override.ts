import { type Choice, command, group, type Scope, select, text } from '#cli/framework/command.ts';
import { CliError, ParamError } from '#cli/framework/errors.ts';
import type { Output } from '#cli/framework/output.ts';
import { plural, shellQuote } from '#cli/framework/text.ts';
import type { ModelOverride } from '#core/provider.ts';
import type { OverrideSyncResult } from '#core/providers/service.ts';
import {
  formatTokens,
  type HarnessInfo,
  harnessIndex,
  modelChoice,
  type ProviderSummary,
  providerChoices,
  refOf,
} from './shared.ts';

const chosen = (scope: Scope) => scope.values.provider as ProviderSummary | undefined;

const provider = (disabled?: (provider: ProviderSummary) => string | undefined) =>
  select({
    summary: 'Provider',
    optional: true,
    target: true,
    placeholder: 'provider',
    details: "Its name or id; without it, the override is global and applies to every provider's model",
    async choices(scope) {
      const providers = await providerChoices(scope, disabled);
      if (!providers.length) return [];
      // No keys and no value: picking it leaves --provider unset, which is also what the prompt starts on.
      const global: Choice<ProviderSummary | undefined> = {
        value: undefined,
        keys: [],
        label: 'All providers',
        hint: 'global',
      };
      return [global, ...providers];
    },
  });

/** The overrides in the chosen scope: the provider's own, or the global ones. */
async function overridesOf(scope: Scope): Promise<Record<string, ModelOverride>> {
  const ctx = await scope.services();
  const provider = chosen(scope);
  return provider ? ctx.providers.get(provider.id).modelOverrides : ctx.providers.modelOverrides();
}

/** One model's override in the chosen scope, empty when it has none. */
async function currentOverride(scope: Scope, model: string): Promise<ModelOverride> {
  const overrides = await overridesOf(scope);
  return Object.hasOwn(overrides, model) ? (overrides[model] as ModelOverride) : {};
}

const describeOverride = (override: ModelOverride) =>
  [
    override.name,
    override.contextWindow && `${formatTokens(override.contextWindow)} context`,
    override.maxOutput && `${formatTokens(override.maxOutput)} output`,
  ]
    .filter(Boolean)
    .join(', ');

/**
 * Models an override can be set for: the provider's saved models, or for a global one, every model a provider
 * saves and every model that already has a global override.
 */
async function settableModels(scope: Scope): Promise<Choice<string>[]> {
  const ctx = await scope.services();
  const provider = chosen(scope);
  const overrides = await overridesOf(scope);
  const models = provider ? ctx.providers.get(provider.id).models : ctx.providers.baseModels();
  const ids = new Set(models.map((model) => model.id));
  const others = provider ? [] : Object.keys(overrides).filter((id) => !ids.has(id));
  return [...models, ...others.map((id) => ({ id }))].map((model) => ({
    ...modelChoice(model),
    hint: Object.hasOwn(overrides, model.id) ? 'overridden' : modelChoice(model).hint,
  }));
}

const modelId = (raw: string) => {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 256) throw new ParamError('must contain 1 to 256 characters');
  return trimmed;
};

/** An override field: unset leaves it as it is; an empty value, as null, clears it. */
const tokens = (summary: string, field: 'contextWindow' | 'maxOutput') =>
  text({
    summary,
    optional: true,
    details: 'An empty value clears it',
    initial: async (scope) => (await currentOverride(scope, scope.values.model as string))[field]?.toString(),
    parse: (raw): number | null => {
      const trimmed = raw.trim();
      if (!trimmed) return null;
      if (!/^\d+$/.test(trimmed) || !Number.isSafeInteger(Number(trimmed)) || Number(trimmed) < 1)
        throw new ParamError('must be a positive integer');
      return Number(trimmed);
    },
  });

function formatResult(result: OverrideSyncResult, harnesses: ReadonlyMap<string, HarnessInfo>) {
  return {
    affected: result.affected,
    failures: result.failures.map((failure) => ({
      provider: { id: failure.providerId, name: failure.providerName },
      ...refOf(failure.harnessId, harnesses),
      message: failure.message,
    })),
  };
}

type FormattedResult = ReturnType<typeof formatResult>;

function renderOutcome(
  verb: 'Saved' | 'Removed',
  result: FormattedResult,
  out: Output,
  scope: { provider?: ProviderSummary; model: string },
) {
  if (scope.provider) {
    out.success(`${verb} override for "${scope.model}" on "${scope.provider.name}".`);
  } else if (result.affected) {
    out.success(`${verb} global override for "${scope.model}" (updated ${plural(result.affected, 'provider')}).`);
  } else {
    out.success(`${verb} global override for "${scope.model}".`);
  }
  for (const failure of result.failures) {
    out.warn(`${failure.provider.name} / ${failure.name}: ${failure.message}`);
  }
}

const list = command({
  name: 'list',
  summary: 'List global or provider model overrides',
  params: { provider: provider() },
  run: (_values, scope): Promise<Record<string, ModelOverride>> => overridesOf(scope),
  render(result, out, { provider }) {
    const rows = Object.entries(result);
    if (!rows.length) {
      out.hint(provider ? `"${provider.name}" has no model overrides.` : 'No global model overrides.');
      return;
    }
    out.table(
      ['MODEL', 'NAME', 'CONTEXT', 'OUTPUT'],
      rows.map(([model, value]) => [
        model,
        value.name ?? '-',
        value.contextWindow?.toString() ?? '-',
        value.maxOutput?.toString() ?? '-',
      ]),
    );
  },
});

const set = command({
  name: 'set',
  summary: "Set fields of a model's override, keeping the others",
  params: {
    provider: provider((provider) => (provider.modelCount ? undefined : 'has no models')),
    model: text({
      summary: 'Model',
      positional: true,
      placeholder: 'model',
      details: 'Its id, exactly; for a provider override, one of its saved models',
      parse: modelId,
      complete: settableModels,
      // A global override may name a model no provider saves yet.
      suggest: async (scope) => ({ choices: await settableModels(scope), open: !chosen(scope) }),
    }),
    name: text({
      summary: 'Display name',
      optional: true,
      details: 'An empty value clears it',
      initial: async (scope) => (await currentOverride(scope, scope.values.model as string)).name,
      parse: (raw): string | null => {
        const trimmed = raw.trim();
        if (trimmed.length > 256) throw new ParamError('must contain at most 256 characters');
        return trimmed || null;
      },
    }),
    context: tokens('Maximum context in tokens', 'contextWindow'),
    output: tokens('Maximum output in tokens', 'maxOutput'),
  },
  async run({ provider, model, name, context, output }, scope) {
    const patch = { name, contextWindow: context, maxOutput: output };
    if (Object.values(patch).every((value) => value === undefined)) {
      if (scope.session.interactive) return undefined;
      throw new CliError('usage', 'Nothing to change', 'Pass --name, --context or --output.');
    }
    const ctx = await scope.services();
    if (provider && !ctx.providers.get(provider.id).models.some((item) => item.id === model))
      throw new CliError('not_found', `Model "${model}" is not saved in "${provider.name}"`);
    const outcome = await ctx.providers.patchModelOverride({ providerId: provider?.id, modelId: model, patch });
    if (outcome.empty) {
      const scoped = provider ? ` --provider ${shellQuote(provider.name)}` : '';
      throw new CliError(
        'usage',
        'Every field of the override would be cleared',
        `Remove it with "oms override remove ${shellQuote(model)}${scoped}".`,
      );
    }
    return formatResult(outcome, await harnessIndex(scope));
  },
  render(result, out, { provider, model }) {
    if (!result) {
      out.hint('Nothing changed.');
      return;
    }
    renderOutcome('Saved', result, out, { provider, model });
  },
  failed: (result) => Boolean(result?.failures.length),
});

const remove = command({
  name: 'remove',
  aliases: ['rm'],
  summary: 'Remove an override and restore inheritance',
  params: {
    provider: provider(),
    model: select({
      summary: 'Model',
      positional: true,
      placeholder: 'model',
      details: 'Its id',
      empty: 'There is no override to remove.',
      async choices(scope) {
        return Object.entries(await overridesOf(scope)).map(([id, override]) => ({
          value: id,
          keys: [id],
          label: id,
          hint: describeOverride(override) || undefined,
        }));
      },
    }),
  },
  confirm: ({ provider, model }) =>
    `Remove the ${provider ? `provider "${provider.name}"` : 'global'} override for "${model}"?`,
  async run({ provider, model }, scope) {
    const ctx = await scope.services();
    const harnesses = await harnessIndex(scope);
    if (!provider) return formatResult(await ctx.providers.removeModelOverride(model), harnesses);
    const saved = await ctx.providers.setProviderModelOverride({
      providerId: provider.id,
      modelId: model,
      override: {},
    });
    return formatResult(
      {
        affected: 1,
        failures: saved.harnessFailures.map((failure) => ({
          providerId: saved.id,
          providerName: saved.name,
          ...failure,
        })),
      },
      harnesses,
    );
  },
  render(result, out, { provider, model }) {
    renderOutcome('Removed', result, out, { provider, model });
  },
  failed: (result) => result.failures.length > 0,
});

export const override = group({
  name: 'override',
  summary: 'Manage global and provider model overrides',
  children: [list, set, remove],
});
