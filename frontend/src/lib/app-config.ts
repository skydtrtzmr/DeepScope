import type { DisplaySettings } from '@/types/graph';
import type defaults from '../../public/app-config.json';

export type GraphSettings = {
  highlight?: { depth: number; depthMax: number; directRelations: number; directRelationsMax: number };
  explore?: { m: number; n: number; mMax: number; nMax: number };
  display?: Partial<DisplaySettings>;
  batchLoad?: { pageSize: number; pageSizeMax: number };
  maxTotalNodes?: number;
};

type GraphService = Partial<typeof defaults.graphApi>;
type AppConfig = GraphSettings & {
  knowledgeTitle?: string;
  isolateKnowledgeDomain?: boolean;
  categoryColors?: typeof defaults.categoryColors;
  defaultApiBaseUrl?: string;
  graphApi?: GraphService;
  thirdPartyGraph?: GraphService;
  // Older deployments keep these three settings at the top level.
  apiBaseUrl?: string;
  apiEndpoints?: GraphService['endpoints'];
  auth?: GraphService['auth'];
};

async function loadConfig(): Promise<AppConfig> {
  try {
    const response = await fetch(new URL('app-config.json', document.baseURI), { cache: 'no-cache' });
    if (response.ok) return (await response.json()) ?? {};
  } catch (error) {
    console.warn('Unable to load app-config.json', error);
  }
  return {};
}

// All entries read the same runtime file once, before issuing any API requests.
export const config = await loadConfig();
const graph = config.graphApi ?? config.thirdPartyGraph;
export const graphEndpoints = graph?.endpoints ?? config.apiEndpoints;
export const graphAuth = graph?.auth ?? config.auth;
const normalize = (value?: string) => typeof value === 'string' ? value.trim().replace(/\/+$/, '') : '';
export const defaultBase = normalize(config.defaultApiBaseUrl);
async function loadBackendUrl(): Promise<string> {
  try {
    const response = await fetch(defaultBase + '/api/knowledge/runtime-config', { cache: 'no-cache' });
    if (response.ok) return normalize((await response.json()).backend_url);
  } catch (error) {
    console.warn('Unable to load knowledge runtime config', error);
  }
  return '';
}
export const backendUrl = await loadBackendUrl();

// The legacy ?api= override only applies to the standard graph API.
const override = normalize(new URLSearchParams(location.search).get('api') ?? '');
export const graphBase = override
  ? (/^https?:\/\//i.test(override) ? override : 'http://' + override)
  : normalize(graph?.baseUrl ?? config.apiBaseUrl);
