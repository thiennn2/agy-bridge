/**
 * `agy models` prints one tab-separated `<id>\t<Display Name>` row per model,
 * preceded by a human-readable status line that is not a model at all:
 *
 *     Fetching available models...
 *     gemini-3.1-pro-high\tGemini 3.1 Pro (High)
 *
 * Both columns are registered so callers may name a model either way — the agy
 * CLI accepts both. Taking the row verbatim instead would make every lookup miss,
 * silently degrading every request to agy's own default and rejecting explicit
 * model names that the accompanying "available models" list shows as available.
 *
 * Older agy builds print bare model names with no tab; those are still parsed
 * one-per-line. The status line is dropped only in the tabular case, where a
 * row without a tab is unambiguously not a model.
 */
export function parseModels(output: string): string[] {
  const rows = output
    .split("\n")
    .map((l) => l.trim().replace(/\s*\(current\)$/, ""))
    .filter((l) => l.length > 0);

  const tabular = rows.some((r) => r.includes("\t"));
  if (!tabular) return rows;

  const names: string[] = [];
  for (const row of rows) {
    if (!row.includes("\t")) continue;
    for (const column of row.split(/\t+/)) {
      const name = column.trim();
      if (name) names.push(name);
    }
  }
  return names;
}

export interface ResolveOptions {
  explicit?: string;
  chain: string[];
  defaultModel?: string;
  /**
   * Pins every tool to one model, ahead of its preference chain. Unlike
   * `defaultModel` (a last-resort fallback), this wins whenever it is available,
   * with the chain kept behind it for fail-over. A per-request `explicit` model
   * still outranks it.
   */
  forcedModel?: string;
}

export interface Resolution {
  model?: string;
  note?: string;
}

export interface ChainResolution {
  models: (string | undefined)[];
  note?: string;
}

export class ModelRegistry {
  private listing: string[] | null = null;
  private pending: Promise<string[] | null> | null = null;

  constructor(private fetchListing: () => Promise<string>) {}

  async available(): Promise<string[] | null> {
    if (this.listing) return this.listing;
    // Cache the promise so concurrent first calls share one fetch.
    this.pending ??= this.fetchListing()
      .then(parseModels)
      .catch(() => null);
    const result = await this.pending;
    if (result) this.listing = result;
    else this.pending = null; // transient failure — retry on the next call
    return result;
  }

  async resolve(opts: ResolveOptions): Promise<Resolution> {
    const r = await this.resolveChain(opts);
    return { model: r.models[0], note: r.note };
  }

  /**
   * Returns every viable model in preference order so callers can fail over
   * (e.g. on quota exhaustion). `[undefined]` means "let agy pick".
   */
  async resolveChain(opts: ResolveOptions): Promise<ChainResolution> {
    const available = await this.available();

    if (opts.explicit) {
      if (available === null) {
        return {
          models: [opts.explicit],
          note: "could not list agy models; passing model through unvalidated",
        };
      }
      if (available.includes(opts.explicit)) return { models: [opts.explicit] };
      throw new Error(
        `Model "${opts.explicit}" is not available. Available models:\n${available.join("\n")}`,
      );
    }

    if (available === null) {
      return {
        models: [undefined],
        note: "could not list agy models; using agy's own default model",
      };
    }
    let models = opts.chain.filter((m) => available.includes(m));
    if (
      opts.defaultModel &&
      available.includes(opts.defaultModel) &&
      !models.includes(opts.defaultModel)
    ) {
      models.push(opts.defaultModel);
    }
    if (opts.forcedModel && available.includes(opts.forcedModel)) {
      models = [opts.forcedModel, ...models.filter((m) => m !== opts.forcedModel)];
    }
    if (models.length === 0) {
      return {
        models: [undefined],
        note: "no preferred model available; using agy's own default model",
      };
    }
    return { models };
  }
}
