import { Ellipsis, Star } from "lucide-react";
import type { CompletionProvider } from "@convex/lib/validators";
import { findCatalogModel, type CatalogModel } from "$lib/chat/model-catalog";
import ProviderLogo, { providerLabel } from "./provider-logo";
import { cn } from "$lib/utils";

export type ModelTab = {
  id: string;
  label: string;
  logoProvider?: string;
  models: CatalogModel[];
};

const LAB_TAB_COUNT = 3;

export function buildModelMenu(
  models: readonly CatalogModel[],
  {
    enabledProviders,
    recentModelIds = [],
    featuredModelIds = [],
  }: {
    enabledProviders: readonly CompletionProvider[];
    recentModelIds?: readonly string[];
    featuredModelIds?: readonly string[];
  },
) {
  const runnable = models.filter(
    (model) =>
      !model.servedBy ||
      model.servedBy.some((provider) => enabledProviders.includes(provider)),
  );

  const starred = new Map<string, CatalogModel>();

  for (const id of [...recentModelIds, ...featuredModelIds]) {
    const match = findCatalogModel(runnable, id);

    if (match && !starred.has(match.id)) starred.set(match.id, match);
  }

  const labCounts = new Map<string, number>();

  for (const model of runnable) {
    labCounts.set(model.provider, (labCounts.get(model.provider) ?? 0) + 1);
  }

  const labs = [...labCounts]
    .sort(
      ([labA, countA], [labB, countB]) =>
        countB - countA || labA.localeCompare(labB),
    )
    .slice(0, LAB_TAB_COUNT)
    .map(([lab]) => lab);

  const tabs: ModelTab[] = [
    { id: "featured", label: "Featured", models: [...starred.values()] },
    ...labs.map((lab) => ({
      id: lab,
      label: providerLabel(lab),
      logoProvider: lab,
      models: runnable.filter((model) => model.provider === lab),
    })),
    {
      id: "more",
      label: "More",
      models: runnable.filter((model) => !labs.includes(model.provider)),
    },
  ];

  return {
    tabs: tabs.filter((tab) => tab.models.length > 0),
    hiddenModelCount: models.length - runnable.length,
  };
}

export function HiddenModelsNotice({
  count,
  onOpenProviderSettings,
  className,
}: {
  count: number;
  onOpenProviderSettings?: () => void;
  className?: string;
}) {
  if (count === 0) return null;

  return (
    <p className={cn("text-muted-foreground", className)}>
      {count} more {count === 1 ? "model needs" : "models need"} another
      provider
      {onOpenProviderSettings ? (
        <>
          {" · "}
          <button
            type="button"
            className="text-foreground focus-visible:ring-ring/60 rounded font-medium underline-offset-2 outline-none hover:underline focus-visible:ring-2"
            data-ph-capture-attribute-action="open_provider_settings"
            onClick={onOpenProviderSettings}
          >
            Connect
          </button>
        </>
      ) : null}
    </p>
  );
}

export default function ProviderTabs({
  tabs,
  activeTab,
  panelId,
  onChange,
  className,
}: {
  tabs: readonly ModelTab[];
  activeTab: string;
  panelId: string;
  onChange: (tab: string) => void;
  className?: string;
}) {
  return (
    <div
      role="tablist"
      aria-label="Model categories"
      aria-orientation="horizontal"
      className={cn("flex items-center gap-1", className)}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const index = tabs.findIndex((tab) => tab.id === activeTab);

        const targetIndex =
          (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) %
          tabs.length;

        const target = tabs[targetIndex];

        if (!target) return;
        onChange(target.id);
        const tab = event.currentTarget.children[targetIndex];

        if (tab instanceof HTMLElement) tab.focus();
      }}
    >
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-label={tab.label}
          title={tab.label}
          aria-controls={panelId}
          aria-selected={tab.id === activeTab}
          tabIndex={tab.id === activeTab ? 0 : -1}
          className={cn(
            "focus-visible:ring-ring/60 inline-flex h-8 flex-1 items-center justify-center rounded-lg transition outline-none focus-visible:ring-2",
            tab.id === activeTab
              ? "bg-hover-fill-strong text-foreground"
              : "text-muted-foreground hover:bg-hover-fill hover:text-foreground",
          )}
          onClick={() => onChange(tab.id)}
        >
          {tab.logoProvider ? (
            <ProviderLogo
              provider={tab.logoProvider}
              className="size-4 shrink-0"
            />
          ) : tab.id === "featured" ? (
            <Star className="size-4 shrink-0" aria-hidden="true" />
          ) : (
            <Ellipsis className="size-4 shrink-0" aria-hidden="true" />
          )}
        </button>
      ))}
    </div>
  );
}
