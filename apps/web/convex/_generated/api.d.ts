/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as acquisition from "../acquisition.js";
import type * as agentQuestions from "../agentQuestions.js";
import type * as agentRuntime from "../agentRuntime.js";
import type * as aiUsage from "../aiUsage.js";
import type * as apiKeys from "../apiKeys.js";
import type * as artifacts from "../artifacts.js";
import type * as authBootstrap from "../authBootstrap.js";
import type * as billing from "../billing.js";
import type * as billingAudit from "../billingAudit.js";
import type * as billingCustomers from "../billingCustomers.js";
import type * as chat from "../chat.js";
import type * as commands from "../commands.js";
import type * as credits from "../credits.js";
import type * as crons from "../crons.js";
import type * as dodo from "../dodo.js";
import type * as executor from "../executor.js";
import type * as files from "../files.js";
import type * as firecrawlRequests from "../firecrawlRequests.js";
import type * as gateway from "../gateway.js";
import type * as githubCredentials from "../githubCredentials.js";
import type * as hostedParse from "../hostedParse.js";
import type * as http from "../http.js";
import type * as imageUploads from "../imageUploads.js";
import type * as inbox from "../inbox.js";
import type * as integrations from "../integrations.js";
import type * as lib_access from "../lib/access.js";
import type * as lib_agentErrors from "../lib/agentErrors.js";
import type * as lib_agentQuestions from "../lib/agentQuestions.js";
import type * as lib_analytics from "../lib/analytics.js";
import type * as lib_artifactContents from "../lib/artifactContents.js";
import type * as lib_artifactRegistry from "../lib/artifactRegistry.js";
import type * as lib_auth from "../lib/auth.js";
import type * as lib_billingWindows from "../lib/billingWindows.js";
import type * as lib_claimedWebJob from "../lib/claimedWebJob.js";
import type * as lib_commandToolKinds from "../lib/commandToolKinds.js";
import type * as lib_contextDev from "../lib/contextDev.js";
import type * as lib_contextHandoff from "../lib/contextHandoff.js";
import type * as lib_credits from "../lib/credits.js";
import type * as lib_docs from "../lib/docs.js";
import type * as lib_dodoProducts from "../lib/dodoProducts.js";
import type * as lib_executorJobs from "../lib/executorJobs.js";
import type * as lib_fileLimits from "../lib/fileLimits.js";
import type * as lib_files from "../lib/files.js";
import type * as lib_firecrawl from "../lib/firecrawl.js";
import type * as lib_gatewayCredential from "../lib/gatewayCredential.js";
import type * as lib_gatewayFetch from "../lib/gatewayFetch.js";
import type * as lib_gatewayProtocol from "../lib/gatewayProtocol.js";
import type * as lib_gatewayToken from "../lib/gatewayToken.js";
import type * as lib_googleServiceAccount from "../lib/googleServiceAccount.js";
import type * as lib_imageUploads from "../lib/imageUploads.js";
import type * as lib_inboxState from "../lib/inboxState.js";
import type * as lib_json from "../lib/json.js";
import type * as lib_legacyTranscriptWork from "../lib/legacyTranscriptWork.js";
import type * as lib_machineRuns from "../lib/machineRuns.js";
import type * as lib_mcpOAuth from "../lib/mcpOAuth.js";
import type * as lib_models from "../lib/models.js";
import type * as lib_payments_agentcard from "../lib/payments/agentcard.js";
import type * as lib_pricingValidators from "../lib/pricingValidators.js";
import type * as lib_providerOrder from "../lib/providerOrder.js";
import type * as lib_providerRetry from "../lib/providerRetry.js";
import type * as lib_quota from "../lib/quota.js";
import type * as lib_r2 from "../lib/r2.js";
import type * as lib_runCancellation from "../lib/runCancellation.js";
import type * as lib_runCreate from "../lib/runCreate.js";
import type * as lib_runExecution from "../lib/runExecution.js";
import type * as lib_runFinalize from "../lib/runFinalize.js";
import type * as lib_runLease from "../lib/runLease.js";
import type * as lib_runLifecycleSchedule from "../lib/runLifecycleSchedule.js";
import type * as lib_runRecovery from "../lib/runRecovery.js";
import type * as lib_runResume from "../lib/runResume.js";
import type * as lib_runTerminal from "../lib/runTerminal.js";
import type * as lib_runs from "../lib/runs.js";
import type * as lib_serviceTier from "../lib/serviceTier.js";
import type * as lib_threadDeletion from "../lib/threadDeletion.js";
import type * as lib_threadHierarchy from "../lib/threadHierarchy.js";
import type * as lib_threadListing from "../lib/threadListing.js";
import type * as lib_threadRetention from "../lib/threadRetention.js";
import type * as lib_threadRunStatus from "../lib/threadRunStatus.js";
import type * as lib_threadUsage from "../lib/threadUsage.js";
import type * as lib_tiers from "../lib/tiers.js";
import type * as lib_tokenUsage from "../lib/tokenUsage.js";
import type * as lib_toolJobs from "../lib/toolJobs.js";
import type * as lib_topUps from "../lib/topUps.js";
import type * as lib_transcriptParts from "../lib/transcriptParts.js";
import type * as lib_transcriptWrites from "../lib/transcriptWrites.js";
import type * as lib_uiModelCatalog from "../lib/uiModelCatalog.js";
import type * as lib_uiPreferences from "../lib/uiPreferences.js";
import type * as lib_usageMeters from "../lib/usageMeters.js";
import type * as lib_validators from "../lib/validators.js";
import type * as lib_wiring from "../lib/wiring.js";
import type * as lib_workSections from "../lib/workSections.js";
import type * as lib_workosVault from "../lib/workosVault.js";
import type * as machines from "../machines.js";
import type * as mcpServers from "../mcpServers.js";
import type * as migrations from "../migrations.js";
import type * as payments from "../payments.js";
import type * as previews from "../previews.js";
import type * as pricing from "../pricing.js";
import type * as providerCredentials from "../providerCredentials.js";
import type * as pullRequests from "../pullRequests.js";
import type * as repositoryKeys from "../repositoryKeys.js";
import type * as retention from "../retention.js";
import type * as runCleanup from "../runCleanup.js";
import type * as runLifecycle from "../runLifecycle.js";
import type * as runRecovery from "../runRecovery.js";
import type * as storageCleanup from "../storageCleanup.js";
import type * as subagents from "../subagents.js";
import type * as subscriptions from "../subscriptions.js";
import type * as threadTitles from "../threadTitles.js";
import type * as threads from "../threads.js";
import type * as topUps from "../topUps.js";
import type * as transcript from "../transcript.js";
import type * as transcriptBlobs from "../transcriptBlobs.js";
import type * as uiPreferences from "../uiPreferences.js";
import type * as usage from "../usage.js";
import type * as usageRetention from "../usageRetention.js";
import type * as webRequests from "../webRequests.js";
import type * as webSearchPool from "../webSearchPool.js";
import type * as webToolHttp from "../webToolHttp.js";
import type * as webTools from "../webTools.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  acquisition: typeof acquisition;
  agentQuestions: typeof agentQuestions;
  agentRuntime: typeof agentRuntime;
  aiUsage: typeof aiUsage;
  apiKeys: typeof apiKeys;
  artifacts: typeof artifacts;
  authBootstrap: typeof authBootstrap;
  billing: typeof billing;
  billingAudit: typeof billingAudit;
  billingCustomers: typeof billingCustomers;
  chat: typeof chat;
  commands: typeof commands;
  credits: typeof credits;
  crons: typeof crons;
  dodo: typeof dodo;
  executor: typeof executor;
  files: typeof files;
  firecrawlRequests: typeof firecrawlRequests;
  gateway: typeof gateway;
  githubCredentials: typeof githubCredentials;
  hostedParse: typeof hostedParse;
  http: typeof http;
  imageUploads: typeof imageUploads;
  inbox: typeof inbox;
  integrations: typeof integrations;
  "lib/access": typeof lib_access;
  "lib/agentErrors": typeof lib_agentErrors;
  "lib/agentQuestions": typeof lib_agentQuestions;
  "lib/analytics": typeof lib_analytics;
  "lib/artifactContents": typeof lib_artifactContents;
  "lib/artifactRegistry": typeof lib_artifactRegistry;
  "lib/auth": typeof lib_auth;
  "lib/billingWindows": typeof lib_billingWindows;
  "lib/claimedWebJob": typeof lib_claimedWebJob;
  "lib/commandToolKinds": typeof lib_commandToolKinds;
  "lib/contextDev": typeof lib_contextDev;
  "lib/contextHandoff": typeof lib_contextHandoff;
  "lib/credits": typeof lib_credits;
  "lib/docs": typeof lib_docs;
  "lib/dodoProducts": typeof lib_dodoProducts;
  "lib/executorJobs": typeof lib_executorJobs;
  "lib/fileLimits": typeof lib_fileLimits;
  "lib/files": typeof lib_files;
  "lib/firecrawl": typeof lib_firecrawl;
  "lib/gatewayCredential": typeof lib_gatewayCredential;
  "lib/gatewayFetch": typeof lib_gatewayFetch;
  "lib/gatewayProtocol": typeof lib_gatewayProtocol;
  "lib/gatewayToken": typeof lib_gatewayToken;
  "lib/googleServiceAccount": typeof lib_googleServiceAccount;
  "lib/imageUploads": typeof lib_imageUploads;
  "lib/inboxState": typeof lib_inboxState;
  "lib/json": typeof lib_json;
  "lib/legacyTranscriptWork": typeof lib_legacyTranscriptWork;
  "lib/machineRuns": typeof lib_machineRuns;
  "lib/mcpOAuth": typeof lib_mcpOAuth;
  "lib/models": typeof lib_models;
  "lib/payments/agentcard": typeof lib_payments_agentcard;
  "lib/pricingValidators": typeof lib_pricingValidators;
  "lib/providerOrder": typeof lib_providerOrder;
  "lib/providerRetry": typeof lib_providerRetry;
  "lib/quota": typeof lib_quota;
  "lib/r2": typeof lib_r2;
  "lib/runCancellation": typeof lib_runCancellation;
  "lib/runCreate": typeof lib_runCreate;
  "lib/runExecution": typeof lib_runExecution;
  "lib/runFinalize": typeof lib_runFinalize;
  "lib/runLease": typeof lib_runLease;
  "lib/runLifecycleSchedule": typeof lib_runLifecycleSchedule;
  "lib/runRecovery": typeof lib_runRecovery;
  "lib/runResume": typeof lib_runResume;
  "lib/runTerminal": typeof lib_runTerminal;
  "lib/runs": typeof lib_runs;
  "lib/serviceTier": typeof lib_serviceTier;
  "lib/threadDeletion": typeof lib_threadDeletion;
  "lib/threadHierarchy": typeof lib_threadHierarchy;
  "lib/threadListing": typeof lib_threadListing;
  "lib/threadRetention": typeof lib_threadRetention;
  "lib/threadRunStatus": typeof lib_threadRunStatus;
  "lib/threadUsage": typeof lib_threadUsage;
  "lib/tiers": typeof lib_tiers;
  "lib/tokenUsage": typeof lib_tokenUsage;
  "lib/toolJobs": typeof lib_toolJobs;
  "lib/topUps": typeof lib_topUps;
  "lib/transcriptParts": typeof lib_transcriptParts;
  "lib/transcriptWrites": typeof lib_transcriptWrites;
  "lib/uiModelCatalog": typeof lib_uiModelCatalog;
  "lib/uiPreferences": typeof lib_uiPreferences;
  "lib/usageMeters": typeof lib_usageMeters;
  "lib/validators": typeof lib_validators;
  "lib/wiring": typeof lib_wiring;
  "lib/workSections": typeof lib_workSections;
  "lib/workosVault": typeof lib_workosVault;
  machines: typeof machines;
  mcpServers: typeof mcpServers;
  migrations: typeof migrations;
  payments: typeof payments;
  previews: typeof previews;
  pricing: typeof pricing;
  providerCredentials: typeof providerCredentials;
  pullRequests: typeof pullRequests;
  repositoryKeys: typeof repositoryKeys;
  retention: typeof retention;
  runCleanup: typeof runCleanup;
  runLifecycle: typeof runLifecycle;
  runRecovery: typeof runRecovery;
  storageCleanup: typeof storageCleanup;
  subagents: typeof subagents;
  subscriptions: typeof subscriptions;
  threadTitles: typeof threadTitles;
  threads: typeof threads;
  topUps: typeof topUps;
  transcript: typeof transcript;
  transcriptBlobs: typeof transcriptBlobs;
  uiPreferences: typeof uiPreferences;
  usage: typeof usage;
  usageRetention: typeof usageRetention;
  webRequests: typeof webRequests;
  webSearchPool: typeof webSearchPool;
  webToolHttp: typeof webToolHttp;
  webTools: typeof webTools;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  exa: import("@exalabs/convex-exa/_generated/component.js").ComponentApi<"exa">;
  posthog: import("@posthog/convex/events-only/_generated/component.js").ComponentApi<"posthog">;
  migrations: import("@convex-dev/migrations/_generated/component.js").ComponentApi<"migrations">;
  webSearchWorkpool: import("@convex-dev/workpool/_generated/component.js").ComponentApi<"webSearchWorkpool">;
};
