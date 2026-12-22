import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AssetFeature, ComparisonResult, RunDetail, RunListItem, RunRequest, ScenarioDefinition, Step } from './lib/types.ts';
import type { v1 } from '@hydrogrid/contracts';
import { getSession, setSession, type Session } from './lib/session.ts';

const BASE = (import.meta.env.VITE_API_URL as string | undefined) ?? 'http://localhost:3001';

export class ApiError extends Error {
  constructor(public status: number, public body: unknown) { super(`API ${status}`); }
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getSession()?.token;
  const response = await fetch(`${BASE}${path}`, { ...init, headers: { 'content-type': 'application/json',
    ...(token ? { authorization: `Bearer ${token}` } : {}), ...init?.headers } });
  const body = await response.json().catch(() => null);
  if (response.status === 401 && token) setSession(null);  // expired or revoked: back to sign-in
  if (!response.ok) throw new ApiError(response.status, body);
  return body as T;
}

export function errorText(error: unknown): string {
  if (error instanceof ApiError) {
    const body = error.body as { error?: string; message?: string; detail?: unknown; issues?: { message: string }[] } | null;
    const detail = body?.message ?? body?.issues?.map(i => i.message).join('; ') ?? (typeof body?.detail === 'string' ? body.detail : '');
    return `${body?.error ?? 'error'} (${error.status})${detail ? `: ${detail}` : ''}`;
  }
  return error instanceof Error ? error.message : String(error);
}

export const useReady = () => useQuery({ queryKey: ['ready'], queryFn: () => api<{ ready: boolean; assistant?: { llm_enabled: boolean; provider: string; model: string | null } | null }>('/api/ready'), refetchInterval: 15_000, retry: false });
export const useScenarios = () => useQuery({ queryKey: ['scenarios'], queryFn: () => api<ScenarioDefinition[]>('/api/scenarios'), staleTime: Infinity });
export const useAssets = () => useQuery({ queryKey: ['assets'], queryFn: () => api<{ features: AssetFeature[] }>('/api/assets'), staleTime: Infinity });
export const useAsset = (id?: string) => useQuery({ queryKey: ['asset', id], enabled: !!id, staleTime: Infinity,
  queryFn: () => api<Record<string, unknown> & { ports: unknown[]; connections: unknown[]; sensors: { metric_code: string; unit: string }[] }>(`/api/assets/${id}`) });
export interface RegistryGraph {
  assets: { asset_id: string; asset_code: string; phase_id: number; asset_type: string; name: string }[];
  connections: { source_asset_id: string; target_asset_id: string; connection_type: string }[];
}
export const useRegistryGraph = () => useQuery({ queryKey: ['registry-graph'], queryFn: () => api<RegistryGraph>('/api/registry/graph'), staleTime: Infinity });
export const useTerrain = (enabled = true) => useQuery({ queryKey: ['terrain'], enabled, staleTime: Infinity, retry: 1,
  queryFn: () => api<import('./lib/terrain.ts').TerrainGrid>('/api/geography/terrain') });
export const useRuns = () => useQuery({ queryKey: ['runs'], queryFn: () => api<RunListItem[]>('/api/runs?limit=100') });
export const useRun = (id?: string) => useQuery({ queryKey: ['run', id], enabled: !!id, staleTime: Infinity, queryFn: () => api<RunDetail>(`/api/runs/${id}`) });
export const stepsQuery = (id?: string) => ({ queryKey: ['steps', id], enabled: !!id, staleTime: Infinity, queryFn: () => api<Step[]>(`/api/runs/${id}/steps`) });
export const useSteps = (id?: string) => useQuery(stepsQuery(id));
export const useRunState = (id?: string, step?: number) => useQuery({ queryKey: ['state', id, step], enabled: !!id && step !== undefined,
  staleTime: Infinity, queryFn: () => api<Record<string, unknown>>(`/api/runs/${id}/state?step=${step}`) });
export const useComparison = (id?: string) => useQuery({ queryKey: ['comparison', id], enabled: !!id, staleTime: Infinity,
  queryFn: () => api<ComparisonResult>(`/api/comparisons/${id}`) });

export function useCreateRun() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (request: RunRequest) => api<{ created: boolean; run: RunDetail }>('/api/runs', { method: 'POST', body: JSON.stringify(request) }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['runs'] }),
  });
}

export interface ComparisonListItem { comparison_id: string; scenario_id: string; modes: string[]; duration_hours: number; start_utc: string; identical_inputs: boolean; created_at: string }
export interface DemoInfo { reset_enabled: boolean; reset_phrase: string; comparisons: { key: string; title: string; request: v1.ComparisonRequest }[]; runs: { key: string; title: string }[] }
export interface SeedResult { comparisons: { key: string; title: string; comparison_id: string }[]; runs: { key: string; title: string; simulation_run_id: string }[] }

export const useComparisons = () => useQuery({ queryKey: ['comparisons'], queryFn: () => api<ComparisonListItem[]>('/api/comparisons?limit=50') });
export const useDemo = () => useQuery({ queryKey: ['demo'], queryFn: () => api<DemoInfo>('/api/demo'), staleTime: Infinity });

export function useSeedDemo() {
  const client = useQueryClient();
  return useMutation({ mutationFn: () => api<SeedResult>('/api/demo/seed', { method: 'POST', body: '{}' }), onSuccess: () => client.invalidateQueries() });
}

export function useResetDemo() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: { confirm: string; reseed: boolean }) =>
      api<{ deleted: Record<string, number>; seeded: SeedResult | null }>('/api/demo/reset', { method: 'POST', body: JSON.stringify(body) }),
    // Deleted runs must disappear from every cache, not just the run list.
    onSuccess: () => client.resetQueries(),
  });
}

export interface ObservationRow { asset_code: string; step_index: number; timestamp_utc: string; metric_code: string; observed_value: number | null; unit: string; quality_flag: string }
export interface InspectionImage extends Record<string, unknown> {
  image_id: string; asset_code: string; phase_id: number; image_type: string; timestamp_utc: string; width_px: number; content_url: string;
  annotation: { defect_class: string; severity_class: string | null; component_name: string; box: number[] | null; review_status: string };
  analysis: { predicted_class: string; method: string; features: Record<string, number>; limitations: string };
}

export const useAnomalies = (id?: string) => useQuery({ queryKey: ['anomalies', id], enabled: !!id, staleTime: Infinity,
  queryFn: () => api<v1.Anomaly[]>(`/api/runs/${id}/anomalies`) });
export const useObservations = (id: string | undefined, query: { asset_code?: string; metric_code?: string; step?: number }) =>
  useQuery({ queryKey: ['observations', id, query], enabled: !!id, staleTime: Infinity,
    queryFn: () => api<ObservationRow[]>(`/api/runs/${id}/observations?${new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]))}`) });
export const useInspection = (phase?: number) => useQuery({ queryKey: ['inspection', phase], staleTime: Infinity,
  queryFn: () => api<InspectionImage[]>(`/api/inspection/images${phase ? `?phase=${phase}` : ''}`) });
export const imageUrl = (contentUrl: string) => {
  const token = getSession()?.token;  // <img> cannot send headers; GET routes accept access_token
  return `${BASE}${contentUrl}${token ? `${contentUrl.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(token)}` : ''}`;
};
export type UploadItem = { upload_id: string; filename: string; kind: string; content_type: string; size_bytes: number; sha256: string;
  summary: Record<string, unknown>; provenance: 'uploaded_unverified'; uploaded_by: string; created_at: string; indexed_chunks?: number };
export type UploadHit = { upload_id: string; filename: string; kind: string; ordinal: number; body: string; score: number };
export const searchUploads = (q: string) => api<{ note: string; results: UploadHit[] }>(`/api/uploads/search?q=${encodeURIComponent(q)}`);
export const listUploads = () => api<{ enabled: boolean; max_bytes: number; uploads: UploadItem[] }>('/api/uploads');
export const uploadFile = (file: File) => api<UploadItem>(`/api/uploads?filename=${encodeURIComponent(file.name)}`,
  { method: 'POST', body: file, headers: { 'content-type': 'application/octet-stream' } });
export const deleteUpload = (id: string) => api<null>(`/api/uploads/${id}`, { method: 'DELETE' });
export const changePassword = (current_password: string, new_password: string) =>
  api<null>('/api/auth/password', { method: 'POST', body: JSON.stringify({ current_password, new_password }) });
export type Acknowledgement = { anomaly_id: string; acknowledged_by: string; note: string; acknowledged_at: string };
export const useAcknowledgements = (runId?: string) => useQuery({ queryKey: ['acks', runId], enabled: !!runId,
  queryFn: () => api<Acknowledgement[]>(`/api/runs/${runId}/acknowledgements`) });
export function useAcknowledge(runId?: string) {
  const client = useQueryClient();
  return useMutation({ mutationFn: ({ id, note }: { id: string; note: string }) =>
    api<Acknowledgement>(`/api/anomalies/${id}/acknowledge`, { method: 'POST', body: JSON.stringify({ note }) }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['acks', runId] }) });
}
export type AuditEvent = { audit_id: number; occurred_at: string; username: string | null; role: string | null; method: string; path: string; status: number; duration_ms: number };
export const auditEvents = (limit = 50) => api<AuditEvent[]>(`/api/audit?limit=${limit}`);
export type UploadSeries = { provenance: 'uploaded_unverified'; filename: string; label_column: string; labels: string[];
  columns: Record<string, (number | null)[]>; skipped: string[]; truncated: boolean };
export const uploadSeries = (id: string) => api<UploadSeries>(`/api/uploads/${id}/series`);
export type ApiUser = { username: string; role: 'viewer' | 'operator'; created_at: string; last_login_at: string | null };
export const listApiUsers = () => api<ApiUser[]>('/api/auth/users');
export const createApiUser = (u: { username: string; password: string; role: 'viewer' | 'operator' }) =>
  api<{ username: string; role: string }>('/api/auth/users', { method: 'POST', body: JSON.stringify(u) });
export const setApiUserRole = (username: string, role: 'viewer' | 'operator') =>
  api<{ username: string; role: string }>(`/api/auth/users/${username}`, { method: 'PATCH', body: JSON.stringify({ role }) });
export const deleteApiUser = (username: string) => api<null>(`/api/auth/users/${username}`, { method: 'DELETE' });
export const deleteRun = (id: string) => api<null>(`/api/runs/${id}`, { method: 'DELETE' });
export const deleteComparison = (id: string) => api<null>(`/api/comparisons/${id}`, { method: 'DELETE' });
export const authConfig = () => api<{ required: boolean }>('/api/auth/config');
export const signIn = async (username: string, password: string): Promise<Session> =>
  api<Session>('/api/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) });
export const useAssessments = (id?: string) => useQuery({ queryKey: ['assessments', id], enabled: !!id,
  queryFn: () => api<v1.AiAssessment[]>(`/api/runs/${id}/assessments`) });

export function useSyncInspection() {
  const client = useQueryClient();
  return useMutation({ mutationFn: () => api<{ images: number; inserted: number }>('/api/inspection/sync', { method: 'POST' }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['inspection'] }) });
}

export function useAssess() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (request: { question: string; simulation_run_id: string; step_index?: number }) =>
      api<v1.AiAssessment>('/api/assistant', { method: 'POST', body: JSON.stringify(request) }),
    onSuccess: (_data, request) => client.invalidateQueries({ queryKey: ['assessments', request.simulation_run_id] }),
  });
}

/** F6: central assistant (B5–B7). Conversations persist server-side; answers are advisory, never actuate. */
export type AskContext = { simulation_run_id?: string | null; step_index?: number | null; asset_code?: string | null; phase?: 'P1' | 'P2' | 'P3' | 'P4' | null; as_of_step?: number | null };
export function useAsk() {
  return useMutation({
    mutationFn: (request: { question: string; conversation_id?: string; context: AskContext }) =>
      api<v1.CentralAnswer>('/api/assistant/ask', { method: 'POST', body: JSON.stringify(request) }),
  });
}
export const useConversation = (id?: string) => useQuery({ queryKey: ['conversation', id], enabled: !!id, staleTime: Infinity, retry: false,
  queryFn: () => api<{ conversation_id: string; created_at_utc: string; turns: v1.CentralAnswer[] }>(`/api/assistant/conversations/${id}`) });
export const useKnowledgeSearch = (q: string, statuses: string, phases: string) => useQuery({
  queryKey: ['knowledge', q, statuses, phases], enabled: q.trim().length >= 2, staleTime: 60_000,
  queryFn: () => api<v1.KnowledgeSearchResult>(`/api/knowledge/search?${new URLSearchParams({ q: q.trim(), k: '8',
    ...(statuses ? { statuses } : {}), ...(phases ? { phases } : {}) })}`) });

/** B2 causal 24 h forecast from a completed run: advisory, not persisted, no events, never actuates. */
export function useForecast() {
  return useMutation({
    mutationFn: ({ runId, ...body }: { runId: string; as_of_step: number; objective: v1.ForecastResult['recommendation']['objective'] }) =>
      api<v1.ForecastResult>(`/api/runs/${runId}/forecast`, { method: 'POST', body: JSON.stringify(body) }),
  });
}

export function useCreateComparison() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (request: v1.ComparisonRequest) => api<ComparisonResult>('/api/comparisons', { method: 'POST', body: JSON.stringify(request) }),
    onSuccess: () => Promise.all([client.invalidateQueries({ queryKey: ['runs'] }), client.invalidateQueries({ queryKey: ['comparisons'] })]),
  });
}
