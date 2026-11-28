export interface PreviewWranglerD1Binding {
  binding: string;
  database_name: string;
  database_id: string;
  migrations_dir?: string;
  migrations_pattern?: string;
  [key: string]: unknown;
}

export interface PreviewWranglerConfig {
  name?: string;
  vars?: Record<string, string>;
  d1_databases?: PreviewWranglerD1Binding[];
  ratelimits?: Array<{
    name: string;
    namespace_id: string;
    simple: { limit: number; period: number };
  }>;
  previews?: {
    vars?: Record<string, string>;
    ratelimits?: Array<{
      name: string;
      namespace_id: string;
      simple: { limit: number; period: number };
    }>;
    [key: string]: unknown;
  };
  triggers?: { crons?: string[]; [key: string]: unknown };
  secrets?: { required?: string[]; [key: string]: unknown };
  [key: string]: unknown;
}

export const PREVIEW_DATABASE_NAME: string;
export const PREVIEW_DATABASE_ID: string;
export const PREVIEW_WORKER_NAME: string;
export const PREVIEW_LIMITER_NAMESPACE: string;

export function addPreviewD1Binding(
  config: PreviewWranglerConfig,
  options: {
    configPath: string;
    databaseName?: string;
    databaseId?: string;
    projectRoot?: string;
  },
): PreviewWranglerConfig & {
  name: string;
  d1_databases: PreviewWranglerD1Binding[];
  secrets: { required: string[]; [key: string]: unknown };
  triggers: { crons: string[]; [key: string]: unknown };
};
