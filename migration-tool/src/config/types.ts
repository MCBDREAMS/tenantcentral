export interface ToolConfig {
  product: { name: string; version: string };
  common: {
    defaultConnectionLimit: number;
    hostedMailboxSettingsSupport: boolean;
    hostedMailboxSettingsThreadCount: number;
    serverCertificateValidationDisabled: boolean;
    recommendedMaximumMessageSizeMB: number;
  };
  azureAuth: {
    authorityHost: string;
    graphScope: string;
    appCertificateValidTimeDays: number;
    regions: Record<
      string,
      { clientIdEnv: string; clientSecretEnv: string; tenantIdEnv: string }
    >;
    requiredGraphApplicationPermissions: string[];
  };
  exchangeClient: {
    powershell: {
      getMailboxIgnoreDefaultScope: boolean;
      maxConnectionUptimeSeconds: number;
      connectionMaintainIntervalSeconds: number;
      retryPolicySeconds: number[];
    };
    connectionWizardValidateStepIntervalSeconds: number;
  };
  mailboxCopy: {
    workloads: Array<"mail" | "calendar" | "contacts" | "tasks" | "archives">;
    downloadBatchSizeBytes: number;
    downloadThreadsCount: number;
    downloadBatchItems: number;
    suppressEmailPreviewGeneration: boolean;
    downloadRetryCount: number;
    downloadRetryBackOffTimeSeconds: number;
    suppressExAddressConversion: boolean;
    supportHiddenFolderOnSource: boolean;
    maxSlotsCount: number;
    downloadRetryCountOnTooManyRequests: number;
    downloadRetryIntervalOnTooManyRequestsSeconds: number;
  };
  engine: {
    minimalReportingIntervalSeconds: number;
    maxLogFilesCount: number;
    dumpFailedItems: boolean;
    dumpLocation: string;
    dumpCapacity: number;
    maxBatchItemsSizeBytes: number;
    maxBatchItemsCount: number;
    uploadRetryCount: number;
    uploadRetryBackOffTimeSeconds: number;
    provisioningPropagationTimeoutSeconds: number;
    keepAlertsNotOlderThanDaysCount: number;
    uploadRetryCountOnTooManyRequests: number;
    uploadRetryIntervalOnTooManyRequestsSeconds: number;
    requireApprovalRequestId: boolean;
  };
  licensing: {
    apiPublicUrlEnv: string;
    mailboxesInLicensingPackageCount: number;
  };
  approval: {
    /** Env var holding Tenant Central app base URL. */
    appBaseUrlEnv: string;
    /** Env var holding Base44 session / API bearer token. */
    authTokenEnv: string;
    functionName: string;
    entityName: string;
    allowedStatuses: Array<
      "pending" | "approved" | "rejected" | "expired" | "executed" | "execution_failed"
    >;
  };
  logging: {
    /** Directory for per-run log files (relative to cwd or absolute). */
    directory: string;
    format: "jsonl" | "text";
    /** Env var that can override directory. */
    directoryEnv: string;
  };
  statusApi: {
    host: string;
    port: number;
    /** Env var holding the bearer token required by /v1/status*. */
    tokenEnv: string;
  };
}

export interface ResolvedAzureApp {
  region: string;
  tenantId: string;
  clientId: string;
  /** Secret is resolved from env only — never persisted in config JSON. */
  clientSecret: string;
}
