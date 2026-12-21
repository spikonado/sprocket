import { describe, expect, it, vi, afterEach } from "vitest";
import {
  fetchGatewayModelCatalog,
  getCatalogModel,
  modelServiceTiers,
  resolveCatalogModel,
} from "./model-catalog";

const catalogPayload = {
  sprocket: {
    protocolVersion: 1,
    defaultModelId: "model-small",
    defaultReasoningEffort: "medium",
    defaultServiceTier: "standard",
    models: [
      {
        id: "model-small",
        label: "Model Small",
        provider: "provider-one",
        supportsImages: false,
        contextWindowTokens: 100_000,
        autoCompactTokenLimit: 80_000,
        reasoningEfforts: ["low", "medium"],
        defaultReasoningEffort: "medium",
        serviceTiers: ["standard", "fast"],
        byokServiceTiers: ["ultrafast"],
        servedBy: ["spikonado", "openrouter"],
        directApiPricing: {
          input: 2,
          cacheRead: 1,
          cacheWrite: {},
          output: 4,
          longContext: null,
          serviceTierMultipliers: { priority: 3 },
        },
      },
    ],
  },
};

describe("gateway model catalog", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("recovers from network and gateway failures before surfacing a catalog error", async () => {
    vi.useFakeTimers();

    const request = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json(catalogPayload));

    vi.stubGlobal("fetch", request);
    const catalog = fetchGatewayModelCatalog();
    await vi.runAllTimersAsync();
    expect(request).toHaveBeenCalledWith(
      "/api/model-catalog",
      expect.anything(),
    );
    await expect(catalog).resolves.toMatchObject({
      defaultModelId: "model-small",
    });
  });

  it("bounds retries when the gateway stalls while sending the body", async () => {
    vi.useFakeTimers();

    const request = vi.fn((_url, { signal }) => ({
      ok: true,
      json: () =>
        new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason)),
        ),
    }));

    vi.stubGlobal("fetch", request);

    const failure = expect(fetchGatewayModelCatalog()).rejects.toThrow(
      "unavailable",
    );

    await vi.runAllTimersAsync();
    await failure;
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("cancels pending retries when the caller aborts", async () => {
    vi.useFakeTimers();
    const request = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 429 }));
    vi.stubGlobal("fetch", request);
    const controller = new AbortController();
    const catalog = fetchGatewayModelCatalog(controller.signal);
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await expect(catalog).rejects.toBe(controller.signal.reason);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each([
    new Response(null, { status: 403 }),
    Response.json({ sprocket: {} }),
    Response.json({
      sprocket: { ...catalogPayload.sprocket, protocolVersion: 999 },
    }),
  ])(
    "rejects permanent catalog failures without retrying (%#)",
    async (response) => {
      vi.useFakeTimers();
      const request = vi.fn().mockResolvedValue(response);
      vi.stubGlobal("fetch", request);

      const failure = expect(fetchGatewayModelCatalog()).rejects.toThrow(
        "unavailable",
      );

      await vi.runAllTimersAsync();
      await failure;
      expect(request).toHaveBeenCalledTimes(1);
    },
  );

  it("maps gateway autoCompactTokenLimit onto autoHandoffTokenLimit", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify(catalogPayload), { status: 200 }),
      ),
    );
    const catalog = await fetchGatewayModelCatalog();
    expect(catalog.models.map((model) => model.autoHandoffTokenLimit)).toEqual(
      catalogPayload.sprocket.models.map(
        (model) => model.autoCompactTokenLimit,
      ),
    );
    expect(catalog.models[0]).not.toHaveProperty("autoCompactTokenLimit");
    expect(catalog.models[0].serviceTiers).toEqual(["standard", "fast"]);
    expect(catalog.models[0].byokServiceTiers).toEqual(["ultrafast"]);
    expect(catalog.models[0].servedBy).toEqual(["spikonado", "openrouter"]);
    expect(catalog.models[0].directApiPricing?.serviceTierMultipliers).toEqual({
      priority: 3,
    });
  });

  it("falls back to the catalog default rather than the first model", async () => {
    const payload = structuredClone(catalogPayload);
    payload.sprocket.models.push({
      ...payload.sprocket.models[0],
      id: "model-large",
      label: "Model XL",
    });
    payload.sprocket.defaultModelId = "model-large";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(payload)),
    );
    const catalog = await fetchGatewayModelCatalog();
    expect(resolveCatalogModel(catalog, "unknown")).toBe("model-large");
    expect(resolveCatalogModel(catalog, "model-small")).toBe("model-small");
  });

  it("preserves gateway and BYOK service tiers", async () => {
    const payload = structuredClone(catalogPayload);
    payload.sprocket.models[0].serviceTiers = ["standard"];
    payload.sprocket.models[0].byokServiceTiers = ["fast", "ultrafast"];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(payload), { status: 200 })),
    );

    const catalog = await fetchGatewayModelCatalog();
    expect(catalog.models[0].serviceTiers).toEqual(["standard"]);
    expect(catalog.models[0].byokServiceTiers).toEqual(["fast", "ultrafast"]);
    expect(modelServiceTiers(catalog.models[0])).toEqual([
      "standard",
      "fast",
      "ultrafast",
    ]);
  });

  it("parses the site's catalog proxy, which has no servedBy", async () => {
    const { servedBy: _, ...model } = catalogPayload.sprocket.models[0];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          sprocket: { ...catalogPayload.sprocket, models: [model] },
        }),
      ),
    );

    const catalog = await fetchGatewayModelCatalog();
    expect(catalog.models[0].servedBy).toBeUndefined();
  });

  it("parses featuredModelIds, aliases, and BYOK-only status", async () => {
    const payload = {
      sprocket: {
        ...catalogPayload.sprocket,
        featuredModelIds: ["claude-opus-5-5", "gemini-4-neon"],
        models: [
          {
            ...catalogPayload.sprocket.models[0],
            id: "claude-opus-5-5",
            aliases: [
              "opus-5.5",
              "claude-opus-5.5",
              "anthropic/claude-opus-5-5",
            ],
            label: "Claude Opus 5.5",
            provider: "anthropic",
            usageWeights: {
              input: 4_000,
              cacheRead: 200,
              cacheWrite: 8_000,
              output: 20_000,
              fastMultiplier: 2,
            },
          },
          {
            ...catalogPayload.sprocket.models[0],
            id: "gemini-4-neon",
            aliases: ["google/gemini-4-neon"],
            label: "Gemini 4 Neon",
            provider: "google",
            serviceTiers: ["standard"],
            usageWeights: null,
          },
        ],
      },
    };

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(payload)),
    );

    const catalog = await fetchGatewayModelCatalog();
    expect(catalog.featuredModelIds).toEqual([
      "claude-opus-5-5",
      "gemini-4-neon",
    ]);
    expect(resolveCatalogModel(catalog, "opus-5.5")).toBe("claude-opus-5-5");
    expect(resolveCatalogModel(catalog, "claude-opus-5.5")).toBe(
      "claude-opus-5-5",
    );
    expect(resolveCatalogModel(catalog, "anthropic/claude-opus-5-5")).toBe(
      "claude-opus-5-5",
    );
    expect(getCatalogModel(catalog, "opus-5.5")?.byokOnly).toBe(false);
    expect(getCatalogModel(catalog, "google/gemini-4-neon")?.byokOnly).toBe(
      true,
    );
  });
});
