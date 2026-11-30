import { type Context, type Logger, Service } from 'cordis';

import { AppError } from '#core/errors.ts';
import type { HarnessFailure } from '#core/harnesses/service.ts';
import type {} from '#core/http/service.ts';
import type {} from '#core/icons/service.ts';
import type {} from '#core/models-dev/service.ts';
import {
  compactModelOverride,
  effectiveModel,
  type ModelInfo,
  type ModelOverride,
  type StoredProvider,
} from '#core/provider.ts';
import type {} from '#core/store/service.ts';
import { candidateId, groupImports, type ImportCandidate, uniqueName, withImportedModels } from './harness-import.ts';
import { type CatalogSource, fetchModelCatalog } from './model-catalog.ts';
import { changesSince, pickedModels } from './model-list.ts';
import type {
  CreateProviderInput,
  ImportFromHarnessesInput,
  ModelOverrideInput,
  PickModelsInput,
  ProviderModelOverrideInput,
  ReorderInput,
  ReviewModelsInput,
  SetModelsInput,
  UpdateProviderInput,
} from './schemas.ts';

import { randomUUID } from 'node:crypto';

declare module 'cordis' {
  interface Context {
    providers: ProviderService;
  }
}

/** How long a provider's model list is reused before it is fetched again. */
const listingMaxAgeMs = 10 * 60_000;

const modelOverrideFields = ['name', 'contextWindow', 'maxOutput'] as const satisfies readonly (keyof ModelOverride)[];

/** A provider's model list as last fetched, and the connection it was fetched with. */
interface Listing {
  connection: string;
  models: ModelInfo[];
  fetchedAt: number;
}

/**
 * The steps of getting a provider's models, for front ends that show progress: asking the provider for its list,
 * then loading model details from models.dev.
 */
export type ModelStage = 'list' | 'details';

export interface ModelProgress {
  /** Called as each step starts. A model list reused from a recent fetch is not asked for, so not reported. */
  onStage?: (stage: ModelStage) => void;
}

/** Per-field update for an override: `undefined` keeps the stored value, `null` clears it. */
export interface ModelOverridePatch {
  name?: string | null;
  contextWindow?: number | null;
  maxOutput?: number | null;
}

export interface OverrideSyncResult {
  affected: number;
  failures: { providerId: string; providerName: string; harnessId: string; message: string }[];
}

function setRecordProperty<T>(target: Record<string, T>, key: string, value: T) {
  Object.defineProperty(target, key, { value, enumerable: true, configurable: true, writable: true });
}

function applyOverridePatch(current: ModelOverride | undefined, patch: ModelOverridePatch): ModelOverride {
  const next: ModelOverride = { ...current };
  for (const field of modelOverrideFields) {
    const value = patch[field];
    if (value === null) delete next[field];
    else if (value !== undefined) (next as Record<string, unknown>)[field] = value;
  }
  return compactModelOverride(next);
}

const connectionOf = (source: CatalogSource) => JSON.stringify([source.baseUrl, source.endpoint, source.apiKey]);

export class ProviderService extends Service {
  static readonly inject = ['store', 'harnesses', 'http', 'modelsDev', 'icons'];
  private readonly logger: Logger;
  /** Model lists fetched this run, so asking what changed after every save costs no request. */
  private readonly listings = new Map<string, Listing>();

  constructor(ctx: Context) {
    super(ctx, 'providers');
    this.logger = ctx.logger('providers');
  }

  list() {
    return this.ctx.store.data.providers.map((provider) => this.summary(provider));
  }

  /**
   * Model ids saved across providers, each with the base fields a global override replaces. A field is kept only
   * when every provider saving the model has the same value. No connection details or credentials.
   */
  baseModels() {
    const models = new Map<string, ModelOverride>();
    for (const provider of this.ctx.store.data.providers)
      for (const model of provider.models) {
        const base = models.get(model.id);
        if (!base)
          models.set(model.id, { name: model.name, contextWindow: model.contextWindow, maxOutput: model.maxOutput });
        else for (const field of modelOverrideFields) if (base[field] !== model[field]) delete base[field];
      }
    return [...models].map(([id, base]) => ({ id, ...base })).sort((a, b) => a.id.localeCompare(b.id));
  }

  /** The detail view of a provider, with its models. */
  get(providerId: string) {
    const provider = this.find(this.ctx.store.data.providers, providerId);
    const globalModelOverrides: Record<string, ModelOverride> = {};
    for (const model of provider.models) {
      if (Object.hasOwn(this.ctx.store.data.modelOverrides, model.id)) {
        setRecordProperty(globalModelOverrides, model.id, this.ctx.store.data.modelOverrides[model.id]);
      }
    }
    return {
      ...this.summary(provider),
      models: provider.models,
      modelOverrides: provider.modelOverrides,
      globalModelOverrides,
      effectiveModels: provider.models.map((model) =>
        effectiveModel(model, globalModelOverrides, provider.modelOverrides),
      ),
      listedModels: provider.listedModels,
    };
  }

  modelOverrides() {
    return this.ctx.store.data.modelOverrides;
  }

  async setModelOverride(input: ModelOverrideInput): Promise<OverrideSyncResult> {
    const override = compactModelOverride(input.override);
    if (!Object.keys(override).length) throw new AppError('bad_request', '请至少填写一项覆盖信息');
    const providers = await this.ctx.store.update((draft) => {
      setRecordProperty(draft.modelOverrides, input.modelId, override);
      return draft.providers.filter((provider) => provider.models.some((model) => model.id === input.modelId));
    });
    return this.syncOverrideProviders(providers);
  }

  async removeModelOverride(modelId: string): Promise<OverrideSyncResult> {
    const providers = await this.ctx.store.update((draft) => {
      delete draft.modelOverrides[modelId];
      return draft.providers.filter((provider) => provider.models.some((model) => model.id === modelId));
    });
    return this.syncOverrideProviders(providers);
  }

  /** Replace local overrides without touching the snapshot; {} restores inheritance. */
  setProviderModelOverride(input: ProviderModelOverrideInput) {
    const override = compactModelOverride(input.override);
    return this.save(input.providerId, (provider) => {
      if (!Object.keys(override).length) {
        delete provider.modelOverrides[input.modelId];
        return;
      }
      if (!provider.models.some((model) => model.id === input.modelId))
        throw new AppError('not_found', '模型不存在或已移除');
      setRecordProperty(provider.modelOverrides, input.modelId, override);
    });
  }

  /**
   * Merge field-level changes onto the latest stored override inside `store.update`. When every field would be
   * cleared, leaves the store untouched and reports `{ empty: true }` so the caller can guide deletion instead.
   */
  async patchModelOverride(input: {
    providerId?: string;
    modelId: string;
    patch: ModelOverridePatch;
  }): Promise<{ empty: true } | ({ empty: false } & OverrideSyncResult)> {
    const providers = await this.ctx.store.update((draft) => {
      if (input.providerId === undefined) {
        const current = Object.hasOwn(draft.modelOverrides, input.modelId)
          ? draft.modelOverrides[input.modelId]
          : undefined;
        const next = applyOverridePatch(current, input.patch);
        if (!Object.keys(next).length) return undefined;
        setRecordProperty(draft.modelOverrides, input.modelId, next);
        return draft.providers.filter((provider) => provider.models.some((model) => model.id === input.modelId));
      }
      const provider = this.find(draft.providers, input.providerId);
      if (!provider.models.some((model) => model.id === input.modelId))
        throw new AppError('not_found', '模型不存在或已移除');
      const current = Object.hasOwn(provider.modelOverrides, input.modelId)
        ? provider.modelOverrides[input.modelId]
        : undefined;
      const next = applyOverridePatch(current, input.patch);
      if (!Object.keys(next).length) return undefined;
      setRecordProperty(provider.modelOverrides, input.modelId, next);
      return [provider];
    });
    if (!providers) return { empty: true };
    return { empty: false, ...(await this.syncOverrideProviders(providers)) };
  }

  private async syncOverrideProviders(providers: StoredProvider[]): Promise<OverrideSyncResult> {
    const failures: OverrideSyncResult['failures'] = [];
    for (const provider of providers) {
      for (const failure of await this.ctx.harnesses.syncProvider(provider)) {
        failures.push({ providerId: provider.id, providerName: provider.name, ...failure });
      }
    }
    return { affected: providers.length, failures };
  }

  /** The editable fields for the editor, the only place the API key is returned. */
  connection(providerId: string) {
    const { name, baseUrl, apiKey, endpoint, vendor, iconUrl } = this.find(this.ctx.store.data.providers, providerId);
    return { name, baseUrl, apiKey, endpoint, vendor, iconUrl: iconUrl ?? '' };
  }

  /**
   * Ask the provider which models it serves, using its saved connection, then fill missing metadata from
   * models.dev. The user picks which models to keep, so only the list itself is recorded as reviewed. models.dev
   * failing does not fail the request; it is reported alongside.
   */
  async fetchModels(
    providerId: string,
    progress: ModelProgress = {},
  ): Promise<{ models: ModelInfo[]; metadataError?: string }> {
    const result = await this.remote(providerId, progress);
    await this.recordListed(providerId, result.models);
    return result;
  }

  /**
   * The provider's model list and how it changed since it was last reviewed. The list is fetched at most every few
   * minutes per connection, so asking again after the saved models change costs no request. The first time, the
   * list is only recorded, so models that were already there are not offered as new. A failure of models.dev is
   * not reported.
   */
  async modelChanges(providerId: string, progress: ModelProgress = {}) {
    const listed = await this.listing(providerId, progress);
    const provider = this.find(this.ctx.store.data.providers, providerId);
    if (!provider.listedModels) {
      await this.recordListed(providerId, listed);
      return { listed, added: [] as ModelInfo[], removed: [] as ModelInfo[] };
    }
    return { listed, ...changesSince(provider.models, provider.listedModels, listed) };
  }

  /**
   * The provider's current listed models without writing `listedModels` to `store.json` (read-only inspection).
   */
  remoteModels(providerId: string, progress: ModelProgress = {}) {
    return this.listing(providerId, progress);
  }

  /** Keep the chosen models of the provider's list, as it was shown, and rewrite the harnesses. */
  pickModels(input: PickModelsInput) {
    return this.save(input.providerId, (provider) => {
      provider.models = pickedModels(provider.models, input.listed, input.selected);
    });
  }

  /** Atomically add listed models to the latest stored provider list, keeping existing models intact. */
  async addListedModels(providerId: string, listed: readonly ModelInfo[], ids: readonly string[]) {
    let added: string[] = [];
    const saved = await this.ctx.store.update((draft) => {
      const provider = this.find(draft.providers, providerId);
      const existing = new Set(provider.models.map((model) => model.id));
      added = [...new Set(ids)].filter((id) => !existing.has(id));
      if (!added.length) return provider;
      provider.models = pickedModels(provider.models, listed, [...existing, ...added]);
      return provider;
    });
    const harnessFailures = added.length ? await this.ctx.harnesses.syncProvider(saved) : [];
    return { ...this.summary(saved), harnessFailures, added };
  }

  /** Atomically remove model ids from the latest stored provider list and rewrite applied harnesses. */
  removeModelIds(providerId: string, ids: readonly string[]) {
    const removed = new Set(ids);
    return this.save(providerId, (provider) => {
      provider.models = provider.models.filter((model) => !removed.has(model.id));
    });
  }

  /** Replace the provider's model list and rewrite it in the harnesses it is applied to. */
  setModels(input: SetModelsInput) {
    return this.save(input.providerId, (provider) => {
      provider.models = input.models;
    });
  }

  /**
   * Apply the review of how the provider's model list changed, and remember the list as reviewed. The harnesses
   * are rewritten only when models were added or removed.
   */
  async reviewModels(input: ReviewModelsInput) {
    if (!input.add.length && !input.remove.length) {
      const saved = await this.ctx.store.update((draft) => {
        const provider = this.find(draft.providers, input.providerId);
        provider.listedModels = input.listed;
        return provider;
      });
      return { ...this.summary(saved), harnessFailures: [] as HarnessFailure[] };
    }
    return this.save(input.providerId, (provider) => {
      const removed = new Set(input.remove);
      const kept = provider.models.filter((model) => !removed.has(model.id));
      const known = new Set(kept.map((model) => model.id));
      provider.models = [...kept, ...input.add.filter((model) => !known.has(model.id))].sort((a, b) =>
        a.id.localeCompare(b.id),
      );
      provider.listedModels = input.listed;
    });
  }

  /**
   * What could be imported from the harness configs, grouped into providers, and the harnesses that could not be
   * read. API keys stay here; they are read again when importing.
   */
  async harnessImports() {
    const { sources, failures } = await this.ctx.harnesses.importSources();
    const candidates = groupImports(sources, this.ctx.store.data.providers).map((candidate) => ({
      id: candidateId(candidate.sources),
      sources: candidate.sources,
      name: candidate.name,
      baseUrl: candidate.connection?.baseUrl,
      endpoint: candidate.connection?.endpoint,
      modelCount: candidate.models.length,
      target: candidate.target,
      reason: candidate.reason,
    }));
    return { candidates, failures };
  }

  /**
   * Import the chosen candidates: each becomes a provider, or joins the existing one with the same connection, and
   * takes over its entries, which are then rewritten the way ohmyswitch writes them. The configs are read again;
   * if a chosen candidate changed meanwhile, nothing is imported. Harness failures do not undo the import.
   */
  async importFromHarnesses(input: ImportFromHarnessesInput) {
    const { sources } = await this.ctx.harnesses.importSources();
    const found = new Map(
      groupImports(sources, this.ctx.store.data.providers).map((candidate) => [
        candidateId(candidate.sources),
        candidate,
      ]),
    );
    const chosen = input.candidates.map(({ sources }) => found.get(candidateId(sources)));
    const changed = () => new AppError('conflict', 'Harness 的配置刚被修改，请重新选择');
    if (chosen.some((candidate) => !candidate?.connection || candidate.reason)) throw changed();
    const enrich = await this.enricher();
    const savedProviders = await this.ctx.store.update((draft) => {
      const names = new Set(draft.providers.map((provider) => provider.name));
      const takenKeys = new Map<string, Set<string>>();
      for (const provider of draft.providers) {
        for (const [harnessId, application] of Object.entries(provider.harnesses)) {
          const set = takenKeys.get(harnessId) ?? new Set<string>();
          set.add(application.key);
          takenKeys.set(harnessId, set);
        }
      }
      const touched = new Map<string, StoredProvider>();
      for (const candidate of chosen as ImportCandidate[]) {
        const connection = candidate.connection as NonNullable<ImportCandidate['connection']>;
        for (const source of candidate.sources) {
          if (takenKeys.get(source.harnessId)?.has(source.key)) throw changed();
        }
        const applications = Object.fromEntries(
          candidate.sources.map((source) => [source.harnessId, { key: source.key }]),
        );
        const models = candidate.models.map(enrich);
        if (candidate.target) {
          const target = draft.providers.find((provider) => provider.id === candidate.target?.providerId);
          if (!target) throw changed();
          if (candidate.sources.some((source) => target.harnesses[source.harnessId])) throw changed();
          Object.assign(target.harnesses, applications);
          target.models = withImportedModels(target.models, models);
          for (const source of candidate.sources) {
            const set = takenKeys.get(source.harnessId) ?? new Set<string>();
            set.add(source.key);
            takenKeys.set(source.harnessId, set);
          }
          touched.set(target.id, structuredClone(target));
          continue;
        }
        const name = uniqueName(candidate.name, names);
        names.add(name);
        const provider: StoredProvider = {
          id: randomUUID(),
          name,
          ...connection,
          models,
          modelOverrides: {},
          harnesses: applications,
          createdAt: new Date().toISOString(),
        };
        draft.providers.push(provider);
        for (const source of candidate.sources) {
          const set = takenKeys.get(source.harnessId) ?? new Set<string>();
          set.add(source.key);
          takenKeys.set(source.harnessId, set);
        }
        touched.set(provider.id, structuredClone(provider));
      }
      return [...touched.values()];
    });
    const harnessFailures: HarnessFailure[] = [];
    for (const provider of savedProviders) {
      harnessFailures.push(...(await this.ctx.harnesses.syncProvider(provider)));
    }
    return {
      providers: savedProviders.map((provider) => this.summary(provider)),
      harnessFailures,
    };
  }

  /**
   * Overwrite model metadata with models.dev values where it has them, save, and rewrite the harnesses. Unlike
   * the fill after fetching, this is an explicit request, so models.dev failing is an error.
   */
  async syncModels(providerId: string, progress: ModelProgress = {}) {
    progress.onStage?.('details');
    const index = await this.ctx.modelsDev.index();
    let unmatched = 0;
    const result = await this.save(providerId, (provider) => {
      const results = provider.models.map((model) => index.sync(model));
      unmatched = results.filter((item) => !item.matched).length;
      provider.models = results.map((item) => item.model);
    });
    return { ...result, unmatched };
  }

  /** Save the connection fields and rewrite the harnesses the provider is applied to. */
  update(input: UpdateProviderInput) {
    return this.patchConnection(input.providerId, {
      name: input.name,
      baseUrl: input.baseUrl,
      apiKey: input.apiKey,
      endpoint: input.endpoint,
      vendor: input.vendor ?? null,
      iconUrl: input.iconUrl ?? null,
    });
  }

  /**
   * Atomically merge partial connection edits onto the latest stored provider inside `store.update`.
   * `undefined` keeps the stored field; `null` clears optional fields (`vendor`, `iconUrl`).
   */
  patchConnection(
    providerId: string,
    patch: {
      name?: string;
      baseUrl?: string;
      apiKey?: string;
      endpoint?: StoredProvider['endpoint'];
      vendor?: StoredProvider['vendor'] | null;
      iconUrl?: string | null;
    },
  ) {
    return this.save(providerId, (provider, providers) => {
      const nextName = patch.name ?? provider.name;
      if (providers.some((item) => item.id !== provider.id && item.name === nextName)) {
        throw new AppError('conflict', `已有名为「${nextName}」的供应商`);
      }
      const nextBaseUrl = patch.baseUrl ?? provider.baseUrl;
      const nextEndpoint = patch.endpoint ?? provider.endpoint;
      // Another address or protocol lists other models; the next read of the list starts over from it.
      if (provider.baseUrl !== nextBaseUrl || provider.endpoint !== nextEndpoint) delete provider.listedModels;
      provider.name = nextName;
      provider.baseUrl = nextBaseUrl;
      provider.apiKey = patch.apiKey ?? provider.apiKey;
      provider.endpoint = nextEndpoint;
      if (patch.vendor === null) delete provider.vendor;
      else if (patch.vendor !== undefined) provider.vendor = patch.vendor;
      if (patch.iconUrl === null || patch.iconUrl === '') delete provider.iconUrl;
      else if (patch.iconUrl !== undefined) provider.iconUrl = patch.iconUrl;
    });
  }

  /**
   * The models a provider serves, by a connection that is not saved yet, with metadata from models.dev where it is
   * available: for choosing them while adding the provider. Nothing is recorded; `create` takes the list back.
   */
  listModels(connection: CatalogSource, progress: ModelProgress = {}) {
    return this.catalog(connection, progress);
  }

  async create(input: CreateProviderInput, progress: ModelProgress = {}) {
    const { listed } = input;
    let models: ModelInfo[] = [];
    if (listed) models = pickedModels([], listed, input.selected ?? []);
    else if (input.modelIds?.length) models = await this.initialModels(input.modelIds, progress);
    const provider: StoredProvider = {
      id: randomUUID(),
      name: input.name,
      baseUrl: input.baseUrl,
      endpoint: input.endpoint,
      ...(input.vendor ? { vendor: input.vendor } : {}),
      apiKey: input.apiKey,
      ...(input.iconUrl ? { iconUrl: input.iconUrl } : {}),
      models,
      modelOverrides: {},
      // The list the user chose from counts as reviewed, so the models left out are not offered as new later.
      ...(listed ? { listedModels: listed.map((model) => model.id) } : {}),
      harnesses: {},
      createdAt: new Date().toISOString(),
    };
    await this.ctx.store.update((draft) => {
      if (draft.providers.some((item) => item.name === provider.name)) {
        throw new AppError('conflict', `已有名为「${provider.name}」的供应商`);
      }
      draft.providers.push(provider);
    });
    if (listed)
      this.listings.set(provider.id, { connection: connectionOf(provider), models: listed, fetchedAt: Date.now() });
    return this.summary(provider);
  }

  /**
   * Save the order of the provider list, then put ohmyswitch's entries in every harness in the same order. The ids
   * must be exactly the current providers; a list that changed meanwhile is rejected so nothing is lost. Harness
   * failures do not undo the save.
   */
  async reorder(input: ReorderInput) {
    await this.ctx.store.update((draft) => {
      const byId = new Map(draft.providers.map((provider) => [provider.id, provider]));
      if (input.providerIds.length !== byId.size || input.providerIds.some((id) => !byId.has(id))) {
        throw new AppError('conflict', '供应商列表已变化，请重试');
      }
      draft.providers = input.providerIds.map((id) => byId.get(id) as StoredProvider);
    });
    return { harnessFailures: await this.ctx.harnesses.reorder() };
  }

  /** Delete the provider, removing it from every harness it is applied to first. */
  async delete(providerId: string) {
    await this.ctx.store.refresh();
    await this.ctx.harnesses.removeProvider(this.find(this.ctx.store.data.providers, providerId));
    await this.ctx.store.update((draft) => {
      const index = draft.providers.findIndex((item) => item.id === providerId);
      if (index < 0) throw new AppError('not_found', '供应商不存在或已删除');
      draft.providers.splice(index, 1);
    });
    this.listings.delete(providerId);
    await this.ctx.icons.forget(providerId);
  }

  /** Models from their ids, with metadata from models.dev where it is available; without it, ids alone. */
  private async initialModels(ids: string[], progress: ModelProgress): Promise<ModelInfo[]> {
    progress.onStage?.('details');
    return ids.map((id) => ({ id })).map(await this.enricher());
  }

  /** Fills a model's missing metadata from models.dev; without models.dev, models are left as they are. */
  private async enricher(): Promise<(model: ModelInfo) => ModelInfo> {
    try {
      const index = await this.ctx.modelsDev.index();
      return (model) => index.enrich(model);
    } catch (error) {
      this.logger.warn('Failed to load models.dev', error);
      return (model) => model;
    }
  }

  /** The provider's model list as fetched recently with its current connection, or fetched now. */
  private async listing(providerId: string, progress: ModelProgress) {
    const provider = this.find(this.ctx.store.data.providers, providerId);
    const cached = this.listings.get(providerId);
    if (cached?.connection === connectionOf(provider) && Date.now() - cached.fetchedAt < listingMaxAgeMs) {
      return cached.models;
    }
    return (await this.remote(providerId, progress)).models;
  }

  /**
   * The models the provider lists now, with metadata from models.dev where it is available. The list is kept for
   * `listing`.
   */
  private async remote(providerId: string, progress: ModelProgress) {
    const provider = this.find(this.ctx.store.data.providers, providerId);
    const connection = connectionOf(provider);
    const result = await this.catalog(provider, progress);
    this.listings.set(providerId, { connection, models: result.models, fetchedAt: Date.now() });
    return result;
  }

  /** The models a connection serves, with metadata from models.dev where it is available. */
  private async catalog(
    source: CatalogSource,
    progress: ModelProgress,
  ): Promise<{ models: ModelInfo[]; metadataError?: string }> {
    progress.onStage?.('list');
    const { models } = await fetchModelCatalog(source, this.ctx.http.fetch, AbortSignal.timeout(20_000));
    try {
      progress.onStage?.('details');
      const index = await this.ctx.modelsDev.index();
      return { models: models.map((model) => index.enrich(model)) };
    } catch (error) {
      this.logger.warn('Failed to load models.dev', error);
      return { models, metadataError: error instanceof AppError ? error.message : '无法读取 models.dev' };
    }
  }

  /** Remember the provider's model list as reviewed. A provider deleted meanwhile is skipped. */
  private recordListed(providerId: string, models: readonly ModelInfo[]) {
    return this.ctx.store.update((draft) => {
      const provider = draft.providers.find((item) => item.id === providerId);
      if (provider) provider.listedModels = models.map((model) => model.id);
    });
  }

  /**
   * Change a provider, then rewrite it in every harness it is applied to. Harness failures do not undo the save;
   * they are returned so the user can see which configs are out of date.
   */
  private async save(
    providerId: string,
    change: (provider: StoredProvider, providers: readonly StoredProvider[]) => void,
  ) {
    const saved = await this.ctx.store.update((draft) => {
      const provider = this.find(draft.providers, providerId);
      change(provider, draft.providers);
      return provider;
    });
    const harnessFailures = await this.ctx.harnesses.syncProvider(saved);
    return { ...this.summary(saved), harnessFailures };
  }

  /**
   * The list view of a provider; the API key is left out because only the connection editor shows it. Only
   * registered harnesses are listed, since nothing can be done with the others.
   */
  private summary(provider: StoredProvider) {
    return {
      id: provider.id,
      name: provider.name,
      baseUrl: provider.baseUrl,
      endpoint: provider.endpoint,
      vendor: provider.vendor,
      modelCount: provider.models.length,
      harnesses: this.ctx.harnesses.appliedTo(provider),
      createdAt: provider.createdAt,
    };
  }

  private find<T extends StoredProvider>(providers: readonly T[], providerId: string) {
    const provider = providers.find((item) => item.id === providerId);
    if (!provider) throw new AppError('not_found', '供应商不存在或已删除');
    return provider;
  }
}
