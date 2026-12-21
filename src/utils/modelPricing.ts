export interface ModelPricing {
    model: string;
    input: number;
    output: number;
    cached: number;
}

const DISTINCT_GEMINI_VARIANTS = ['lite', 'image', 'vision', 'audio', 'tts', 'live', 'embedding', 'embeddings', 'robotics', 'native'];
const GEMINI_ALIAS_TOKENS = ['high', 'medium', 'low', 'minimal', 'thinking', 'tiered', 'xhigh', 'extra'];
const GEMINI_EXPERIMENTAL_TOKENS = ['exp', 'experimental', 'preview', 'test'];

const isAliasSuffix = (suffix: string[]) => {
    const distinctVariant = suffix.some(token => DISTINCT_GEMINI_VARIANTS.includes(token));
    let experimental = false;
    return !distinctVariant && suffix.every(token => {
        if (GEMINI_EXPERIMENTAL_TOKENS.includes(token)) experimental = true;
        return experimental || /^[a-z]$/.test(token) || GEMINI_ALIAS_TOKENS.includes(token);
    });
};

// Keep this policy aligned with menu_bar_usage::pricing_keys. Experimental
// names estimate the same version/family, without borrowing a media model's rate.
const pricingKeys = (model: string) => {
    const name = model.toLowerCase().replace(/-n$/, '');
    const tokens = name.match(/[a-z]+|[0-9]+/g) || [];
    const exact = tokens.join('-');
    const versionedGemini = /^gemini-([0-9]+(?:-[0-9]+)*)-(flash(?:-lite)?|pro|[a-z]+)(?:-(.*))?$/.exec(exact);
    if (versionedGemini) {
        const family = versionedGemini[2];
        if (!DISTINCT_GEMINI_VARIANTS.includes(family)) {
            const suffix = versionedGemini[3]?.split('-') || [];
            const alias = isAliasSuffix(suffix);
            const codename = !['flash', 'flash-lite', 'pro'].includes(family) ? family : undefined;
            return {
                exact,
                base: alias ? `gemini-${versionedGemini[1]}-${family}` : undefined,
                codename: alias ? codename : undefined,
                versionless: false,
            };
        }
    }
    const versionlessGemini = /^gemini-([a-z]+)(?:-(.*))?$/.exec(exact);
    if (versionlessGemini) {
        const family = versionlessGemini[1];
        if (!['flash', 'pro', ...DISTINCT_GEMINI_VARIANTS].includes(family)) {
            const suffix = versionlessGemini[2]?.split('-') || [];
            const alias = isAliasSuffix(suffix);
            return {
                exact,
                base: alias ? `gemini-${family}` : undefined,
                codename: alias ? family : undefined,
                versionless: true,
            };
        }
    }
    // Effort tiers and thinking use the same model's token rates, not a separate
    // price tier. Keep the version digits so neighbouring models never merge.
    const claude = /^(claude(?:opus|sonnet|haiku)\d+)(?:low|medium|high|xhigh|thinking)?$/.exec(name.replace(/[^a-z0-9]/g, ''));
    return { exact: claude ? claude[1] : name.replace(/[^a-z0-9]/g, ''), base: undefined, codename: undefined, versionless: false };
};

export function findModelPricing(model: string, snapshot: { prices: ModelPricing[] } | null) {
    const keys = pricingKeys(model);
    const entries = snapshot?.prices.map(price => ({ price, keys: pricingKeys(price.model) })) || [];
    let matches = entries.filter(entry => entry.keys.exact === keys.exact);
    if (!matches.length && keys.base) {
        const aliases = entries.filter(entry => entry.keys.base === keys.base);
        const base = aliases.filter(entry => entry.keys.exact === keys.base);
        matches = base.length ? base : aliases;
    }
    // Allow versionless Gemini codenames (e.g. "Gemini Neon (Medium)" / "Gemini Helium (High)")
    // to match a unique versioned codename price (e.g. "gemini-4-neon"), and vice versa,
    // without ever crossing between two explicit versions (e.g. gemini-5-neon vs gemini-4-neon).
    if (!matches.length && keys.codename) {
        const cross = entries.filter(entry =>
            entry.keys.codename === keys.codename && (keys.versionless || entry.keys.versionless)
        );
        const preferred = cross.filter(entry => entry.keys.exact === entry.keys.base);
        matches = preferred.length ? preferred : cross;
    }
    if (matches.length !== 1) return undefined;
    const price = matches[0].price;
    return [price.input, price.output, price.cached].every(value => Number.isFinite(value) && value >= 0) ? price : undefined;
}

export function estimateApiCost(models: Array<{ model: string; input_tokens: number; output_tokens: number; cached_tokens: number }>, snapshot: { prices: ModelPricing[] } | null) {
    return models.reduce((result, model) => {
        if (model.input_tokens === 0 && model.output_tokens === 0 && model.cached_tokens === 0) return result;
        const price = findModelPricing(model.model, snapshot);
        if (!price) result.unpricedModels += 1;
        else {
            result.pricedModels += 1;
            result.usd += (model.input_tokens * price.input + model.output_tokens * price.output + model.cached_tokens * price.cached) / 1_000_000;
        }
        return result;
    }, { usd: 0, pricedModels: 0, unpricedModels: 0 });
}
