import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AssetFeature, ComparisonResult, RunDetail, RunListItem, RunRequest, ScenarioDefinition, Step } from './lib/types.ts';
import type { v1 } from '@hydrogrid/contracts';
import { getSession, setSession, type Session } from './lib/session.ts';
import { BUILTIN_VERSION, useApp } from './store.ts';

// 'auto': the API on port 3001 of whatever host served the page, so LAN sharing survives a change of network address.
const RAW_BASE = (import.meta.env.VITE_API_URL as string | undefined) ?? 'http://localhost:3001';
const BASE = RAW_BASE === 'auto' && typeof location !== 'undefined' ? `${location.protocol}//${location.hostname}:3001` : RAW_BASE;

export class ApiError extends Error {
  constructor(public status: number, public body: unknown) { super(`API ${status}`); }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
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
/** Active Project Studio scope. Built-in HG-001 keeps the original endpoints; other projects read their frozen version. */
export function useScope() {
  const projectId = useApp(s => s.projectId), versionId = useApp(s => s.versionId);
  return { projectId, versionId, builtin: !versionId || versionId === BUILTIN_VERSION };
}
const versioned = (versionId: string | undefined, builtinPath: string, suffix: string) =>
  !versionId || versionId === BUILTIN_VERSION ? builtinPath : `/api/versions/${versionId}/${suffix}`;
export const useScenarios = () => {
  const { versionId } = useScope();
  return useQuery({ queryKey: ['scenarios', versionId], staleTime: Infinity,
    queryFn: () => api<ScenarioDefinition[]>(versioned(versionId, '/api/scenarios', 'scenarios')) });
};
export const useAssets = () => {
  const { versionId } = useScope();
  return useQuery({ queryKey: ['assets', versionId], staleTime: Infinity,
    queryFn: () => api<{ features: AssetFeature[] }>(versioned(versionId, '/api/assets', 'assets')) });
};
export const useAsset = (id?: string) => useQuery({ queryKey: ['asset', id], enabled: !!id, staleTime: Infinity,
  queryFn: () => api<Record<string, unknown> & { ports: unknown[]; connections: unknown[]; sensors: { metric_code: string; unit: string }[] }>(`/api/assets/${id}`) });
export interface RegistryGraph {
  assets: { asset_id: string; asset_code: string; phase_id: number; asset_type: string; name: string }[];
  connections: { source_asset_id: string; target_asset_id: string; connection_type: string }[];
}
export const useRegistryGraph = () => {
  const { versionId } = useScope();
  return useQuery({ queryKey: ['registry-graph', versionId], staleTime: Infinity,
    queryFn: () => api<RegistryGraph>(versioned(versionId, '/api/registry/graph', 'graph')) });
};
/** U2: display terrain of the active version (HG-001 synthetic DEM, the project's own uploaded DEM, or an explicit flat fallback). */
export const useTerrain = (enabled = true) => {
  const { versionId } = useScope();
  return useQuery({ queryKey: ['terrain', versionId], enabled: enabled && !!versionId, staleTime: Infinity, retry: 1,
    queryFn: () => api<import('./lib/terrain.ts').VersionTerrain>(`/api/versions/${versionId}/terrain`) });
};
export const useRuns = () => {
  const { projectId, versionId, builtin } = useScope();
  return useQuery({ queryKey: ['runs', projectId, versionId],
    queryFn: () => api<RunListItem[]>(`/api/runs?limit=100&project_id=${projectId}${builtin || !versionId ? '' : `&version_id=${versionId}`}`) });
};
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
    mutationFn: async (request: RunRequest) => {
      const { projectId, versionId } = useApp.getState();
      if (!versionId || versionId === BUILTIN_VERSION)
        return api<{ created: boolean; run: RunDetail }>('/api/runs', { method: 'POST', body: JSON.stringify(request) });
      // Project twins run as asynchronous jobs against their frozen version.
      const job = await waitForJob(await submitJob(projectId, versionId, 'run', request));
      const runId = job.result_run_ids?.[0];
      if (job.status !== 'completed' || !runId) throw new Error(job.error ?? `Job ${job.status}`);
      return { created: true, run: await api<RunDetail>(`/api/runs/${runId}`) };
    },
    onSuccess: () => Promise.all([client.invalidateQueries({ queryKey: ['runs'] }), client.invalidateQueries({ queryKey: ['jobs'] })]),
  });
}

export interface ComparisonListItem { comparison_id: string; scenario_id: string; modes: string[]; duration_hours: number; start_utc: string; identical_inputs: boolean; created_at: string }
export interface DemoInfo { reset_enabled: boolean; reset_phrase: string; comparisons: { key: string; title: string; request: v1.ComparisonRequest }[]; runs: { key: string; title: string }[] }
export interface SeedResult { comparisons: { key: string; title: string; comparison_id: string }[]; runs: { key: string; title: string; simulation_run_id: string }[] }

export const useComparisons = () => {
  const { projectId } = useScope();
  return useQuery({ queryKey: ['comparisons', projectId], queryFn: () => api<ComparisonListItem[]>(`/api/comparisons?limit=50&project_id=${projectId}`) });
};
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
export type PresentationFile = { name: string; kind: 'image' | 'video' | 'pdf' | 'page' | 'document'; content_type: string; size_bytes: number; modified_utc: string };
export const usePresentationFiles = () => useQuery({ queryKey: ['presentation'], staleTime: 30_000,
  queryFn: () => api<{ enabled: boolean; files: PresentationFile[] }>('/api/presentation') });
/** View or download URL of a presentation file (token in the query: video, img and links cannot send headers). */
export const presentationUrl = (name: string, download = false) => imageUrl(`/api/presentation/files/${encodeURIComponent(name)}${download ? '?download=1' : ''}`);
export type UploadItem = { upload_id: string; filename: string; kind: string; content_type: string; size_bytes: number; sha256: string;
  summary: Record<string, unknown>; provenance: 'uploaded_unverified'; uploaded_by: string; created_at: string; indexed_chunks?: number };
export type UploadHit = { upload_id: string; filename: string; kind: string; ordinal: number; body: string; score: number };
const pid = () => useApp.getState().projectId;
export const searchUploads = (q: string) => api<{ note: string; results: UploadHit[] }>(`/api/uploads/search?q=${encodeURIComponent(q)}&project_id=${pid()}`);
export const listUploads = () => api<{ enabled: boolean; max_bytes: number; uploads: UploadItem[] }>(`/api/uploads?project_id=${pid()}`);
export const uploadFile = (file: File) => api<UploadItem>(`/api/uploads?filename=${encodeURIComponent(file.name)}&project_id=${pid()}`,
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
      api<v1.CentralAnswer>('/api/assistant/ask', { method: 'POST', body: JSON.stringify({ ...request, project_id: useApp.getState().projectId }) }),
  });
}
export const useConversation = (id?: string) => useQuery({ queryKey: ['conversation', id], enabled: !!id, staleTime: Infinity, retry: false,
  queryFn: () => api<{ conversation_id: string; created_at_utc: string; turns: v1.CentralAnswer[] }>(`/api/assistant/conversations/${id}`) });
export const useKnowledgeSearch = (q: string, statuses: string, phases: string) => useQuery({
  queryKey: ['knowledge', q, statuses, phases, pid()], enabled: q.trim().length >= 2, staleTime: 60_000,
  queryFn: () => api<v1.KnowledgeSearchResult>(`/api/knowledge/search?${new URLSearchParams({ q: q.trim(), k: '8',
    ...(statuses ? { statuses } : {}), ...(phases ? { phases } : {}), project_id: pid() })}`) });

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
    mutationFn: async (request: v1.ComparisonRequest) => {
      const { projectId, versionId } = useApp.getState();
      if (!versionId || versionId === BUILTIN_VERSION)
        return api<ComparisonResult>('/api/comparisons', { method: 'POST', body: JSON.stringify(request) });
      const job = await waitForJob(await submitJob(projectId, versionId, 'comparison', request));
      if (job.status !== 'completed' || !job.comparison_id) throw new Error(job.error ?? `Job ${job.status}`);
      return api<ComparisonResult>(`/api/comparisons/${job.comparison_id}`);
    },
    onSuccess: () => Promise.all([client.invalidateQueries({ queryKey: ['runs'] }), client.invalidateQueries({ queryKey: ['comparisons'] })]),
  });
}

// ---------------------------------------------------------------- Project Studio (HG-PDS v1.0)
export type Finding = { layer: string; severity: 'error' | 'warning' | 'info'; dataset: string | null; record: number | null; field: string | null; message: string; action: string | null };
export type LayerCounts = Record<string, { errors: number; warnings: number }>;
export interface ProjectListItem {
  project_id: string; project_code: string; name: string; description: string; data_mode: string; source: string; builtin: boolean; status: string;
  created_at: string; archived_at: string | null; latest_version_id: string | null; latest_version: number | null; latest_version_label: string | null;
  dataset_count: number; latest_run: { simulation_run_id: string; scenario_id: string; dispatch_mode: string; created_at: string } | null;
  latest_validation: { ready: boolean; counts: LayerCounts; created_at: string } | null;
}
export interface RequiredAssumption { parameter: string; file: string; path: string; suggested_value: unknown; unit?: string | null; reason?: string; source?: string; [k: string]: unknown }
export interface ValidationReport { report_id: string; ready: boolean; findings: Finding[]; required_assumptions: RequiredAssumption[]; summary: Record<string, unknown>; counts: LayerCounts; created_at?: string }
export interface ProjectVersion { version_id: string; version_number: number; label: string; normalized_sha256: string; bundle_sha256: string | null;
  summary: Record<string, unknown>; created_by: string | null; created_at: string; run_count: number }
export interface ProjectDataset { path: string; file_id: string; source: string; format: string; row_count: number | null; sha256: string; findings: Finding[]; updated_at: string; meta: Record<string, unknown> | null }
export interface ProjectFile { file_id: string; filename: string; size_bytes: number; sha256: string; status: string; rejection: string | null; dataset_paths: string[]; uploaded_by: string | null; uploaded_at: string }
export interface Approval { parameter: string; value: unknown; unit: string | null; justification: string; approved_by: string | null; approved_at: string }
export interface ProjectDetail extends Omit<ProjectListItem, 'latest_validation'> {
  versions: ProjectVersion[]; datasets: ProjectDataset[]; files: ProjectFile[]; approvals: Approval[]; latest_validation: ValidationReport | null;
}
export interface CatalogueColumn { name: string; type: string; unit: string | null; required: boolean; description: string; enum?: string[] }
export interface CatalogueDataset { dataset_id: string; path: string; phase_id: number | null; requirement: string; format: string; description: string; columns: CatalogueColumn[]; condition?: string | null }
export interface Catalogue { schema_version: string; kit_root: string; datasets: CatalogueDataset[]; limits: Record<string, unknown>; topology_limits?: Record<string, unknown> }
export interface VersionDetail { version_id: string; project_id: string; project_code: string; builtin: boolean; version_number: number; label: string;
  normalized_sha256: string; bundle_sha256: string | null; approvals: Record<string, unknown>; summary: Record<string, unknown>; registry_case: string;
  source_ids: Record<string, string>; configuration: { case: Record<string, unknown>; dispatch: Record<string, unknown>; geography: Record<string, unknown>; service_storage: unknown } | null; created_at: string }
export interface JobLog { at: string; stage: string; message: string; level?: string }
export interface Job { job_id: string; project_id: string; version_id: string; kind: 'run' | 'comparison'; request: Record<string, unknown>; status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  stage: string | null; progress: number; error: string | null; result_run_ids: string[] | null; comparison_id: string | null; cancel_requested: boolean;
  logs?: JobLog[]; created_by: string | null; created_at: string; started_at: string | null; finished_at: string | null }

export const useCatalogue = () => useQuery({ queryKey: ['pds-catalogue'], staleTime: Infinity, queryFn: () => api<Catalogue>('/api/pds/catalogue') });
export const packageUrl = (kind: string) => `${BASE}/api/pds/packages/${kind}`;
export const useProjects = (archived = false) => useQuery({ queryKey: ['projects', archived], queryFn: () => api<ProjectListItem[]>(`/api/projects${archived ? '?archived=true' : ''}`) });
/** "<code> · <name>" of the active project, for captions (undefined while loading). */
export function useActiveProjectName() {
  const projectId = useApp(s => s.projectId);
  const p = useProject(projectId);
  return p.data ? `${p.data.project_code} · ${p.data.name}` : undefined;
}
export const useProject = (id?: string) => useQuery({ queryKey: ['project', id], enabled: !!id, queryFn: () => api<ProjectDetail>(`/api/projects/${id}`) });
export const useVersion = (id?: string) => useQuery({ queryKey: ['version', id], enabled: !!id, staleTime: Infinity, queryFn: () => api<VersionDetail>(`/api/versions/${id}`) });
export const useJobs = (projectId?: string) => useQuery({ queryKey: ['jobs', projectId], enabled: !!projectId, refetchInterval: q =>
  (q.state.data ?? []).some(j => j.status === 'queued' || j.status === 'running') ? 1500 : false,
  queryFn: () => api<Job[]>(`/api/projects/${projectId}/jobs`) });
export const useJob = (id?: string) => useQuery({ queryKey: ['job', id], enabled: !!id, refetchInterval: q =>
  q.state.data && (q.state.data.status === 'queued' || q.state.data.status === 'running') ? 1500 : false,
  queryFn: () => api<Job>(`/api/jobs/${id}`) });
export const datasetPreview = (projectId: string, path: string, rows = 20) =>
  api<{ path: string; format: string; row_count: number | null; preview: unknown }>(`/api/projects/${projectId}/datasets/preview?path=${encodeURIComponent(path)}&limit=${rows}`);

const post = <T>(path: string, body: unknown = {}) => api<T>(path, { method: 'POST', body: JSON.stringify(body) });
/** Project version report (feature E): CSV downloads; HTML opens in a new tab for print/save as PDF. Fetched with the session token. */
export async function openVersionReport(versionId: string, format: 'html' | 'csv') {
  const token = getSession()?.token;
  const tab = format === 'html' ? window.open('', '_blank') : null;
  const response = await fetch(`${BASE}/api/versions/${versionId}/report?format=${format}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  if (!response.ok) { tab?.close(); throw new ApiError(response.status, await response.json().catch(() => null)); }
  const name = /filename="([^"]+)"/.exec(response.headers.get('content-disposition') ?? '')?.[1] ?? `report.${format}`;
  const url = URL.createObjectURL(await response.blob());
  if (tab) tab.location.href = url;
  else Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export const projectApi = {
  create: (body: { project_code?: string; name: string; description?: string; data_mode: 'synthetic' | 'measured' | 'mixed' }) => post<ProjectDetail>('/api/projects', body),
  update: (id: string, body: { name?: string; description?: string }) => api<ProjectDetail>(`/api/projects/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  duplicate: (id: string, body: { project_code?: string; name: string }) => post<ProjectDetail>(`/api/projects/${id}/duplicate`, body),
  archive: (id: string) => post<ProjectDetail>(`/api/projects/${id}/archive`),
  remove: (id: string, code: string) => api<{ project_code: string; deleted: Record<string, number> }>(`/api/projects/${id}?confirm=${encodeURIComponent(code)}`, { method: 'DELETE' }),
  deleteDataset: (id: string, path: string) => api<null>(`/api/projects/${id}/datasets?path=${encodeURIComponent(path)}`, { method: 'DELETE' }),
  validate: (id: string) => post<ValidationReport>(`/api/projects/${id}/validate`),
  approve: (id: string, items: { parameter: string; value: unknown; unit?: string | null; justification: string }[]) => post<ProjectDetail>(`/api/projects/${id}/assumptions`, { items }),
  revoke: (id: string, parameter: string) => api<null>(`/api/projects/${id}/assumptions?parameter=${encodeURIComponent(parameter)}`, { method: 'DELETE' }),
  freeze: (id: string, label?: string) => post<{ version_id: string; version_number: number; bundle_sha256: string }>(`/api/projects/${id}/versions`, label ? { label } : {}),
  cancelJob: (id: string) => post<Job>(`/api/jobs/${id}/cancel`),
  rerunJob: (id: string) => post<Job>(`/api/jobs/${id}/rerun`),
};
export const submitJob = (projectId: string, versionId: string, kind: 'run' | 'comparison', request: unknown) =>
  post<Job>(`/api/projects/${projectId}/jobs`, { version_id: versionId, kind, request });
export async function waitForJob(job: Job, onUpdate?: (job: Job) => void): Promise<Job> {
  let current = job;
  while (current.status === 'queued' || current.status === 'running') {
    await new Promise(r => setTimeout(r, 1500));
    current = await api<Job>(`/api/jobs/${current.job_id}`);
    onUpdate?.(current);
  }
  return current;
}

/** Upload with byte progress (fetch has no upload progress); resolves with the ingest result. */
export function uploadProjectFile(projectId: string, file: File, onProgress: (fraction: number) => void) {
  return new Promise<{ file_id: string; status: string; datasets: { path: string | null; source: string; rows: number | null; errors: number; warnings: number; status: string }[]; rejection?: string | null }>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${BASE}/api/projects/${projectId}/files?filename=${encodeURIComponent(file.name)}`);
    xhr.setRequestHeader('content-type', 'application/octet-stream');
    const token = getSession()?.token;
    if (token) xhr.setRequestHeader('authorization', `Bearer ${token}`);
    xhr.upload.onprogress = e => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    xhr.onload = () => {
      let body: unknown = null;
      try { body = JSON.parse(xhr.responseText); } catch { /* non-JSON error */ }
      // 422 with status "rejected" is a recorded L1 rejection: show it like any other upload result.
      if ((xhr.status >= 200 && xhr.status < 300) || (xhr.status === 422 && (body as { status?: string } | null)?.status === 'rejected')) resolve(body as never);
      else reject(new ApiError(xhr.status, body));
    };
    xhr.onerror = () => reject(new Error('Network error during upload'));
    xhr.send(file);
  });
}

/** Engine slot code → the project's own asset ID (empty for the built-in HG-001 project, whose codes are its IDs). */
/** Plant ratings of the active twin, from its registry design parameters (never HG-001 constants). */
export function usePlantRatings() {
  const assets = useAssets();
  const dp = (code: string) => (assets.data?.features.find(f => f.properties.asset_code === code)?.properties.design_parameters ?? {}) as Record<string, number | undefined>;
  const codes = (assets.data?.features ?? []).map(f => f.properties.asset_code);
  const units = (re: RegExp) => codes.filter(c => re.test(c)).sort();
  const turbines = units(/^HG001-P2-TRB\d{3}$/), pumps = units(/^HG001-P4-PMP\d{3}$/);
  const sum = (xs: (number | undefined)[]) => xs.every(x => typeof x === 'number') && xs.length ? xs.reduce((a, x) => a + (x as number), 0) : undefined;
  return {
    loaded: !!assets.data,
    turbineRatingW: (code: string) => dp(code).rated_power_w,
    hydroCapacityW: sum(turbines.map(c => dp(c).rated_power_w)),
    pumpCapacityW: sum(pumps.map(c => dp(c).rated_power_w)),
    solarBlocks: units(/^HG001-P2-FPV\d{3}$/).length,
    solarAcW: dp('HG001-P2-SPP001').ac_capacity_w,
    importLimitW: dp('HG001-P3-GRD001').import_limit_w,
    exportLimitW: dp('HG001-P3-GRD001').export_limit_w,
  };
}

export function useSourceIds(): Record<string, string> {
  const { versionId, builtin } = useScope();
  const v = useVersion(builtin ? undefined : versionId);
  return v.data?.source_ids ?? {};
}
