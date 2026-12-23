import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api.ts';

/** HydroFlow provenance: every number on these screens carries one of these. */
export type Provenance = 'cfd_solved' | 'surrogate_predicted' | 'ai_field_estimate' | 'reference_pack' | 'analytical' | 'illustrative';

export type Gate = { value: number | null; target: number | string; pass: boolean };
export interface HfCase {
  case_id: string; tag: string; inputs: { flow_m3_s: number; opening: number }; mesh_level: number; iterations: number;
  status: 'queued' | 'running' | 'accepted' | 'rejected' | 'failed' | 'cancelled'; stage?: string | null; reason?: string | null;
  iteration?: number | null; provenance: Provenance;
  performance?: { flow_m3_s: number; runner_head_m: number; torque_n_m: number; shaft_power_w: number; runner_hydraulic_efficiency: number;
    hydraulic_power_w: number; loss_power_w: number };
  checks?: { euler_torque_n_m: number; euler_gap: number; mass_imbalance: number; [k: string]: unknown };
  cavitation?: { margin_pa: number; below_vapour_pressure: boolean; [k: string]: unknown };
  gates?: Record<string, Gate>; mesh_quality?: Record<string, unknown>; wall_time_s?: number;
  case_input_sha256?: string | null; geometry_sha256?: string | null; created_at?: string;
}
export interface HfStatus {
  worker_online: boolean; worker_error: string | null; worker: { queue: number; running: string | null; threads: number } | null;
  capabilities: { solver: Record<string, string>; envelope: { flow_m3_s: [number, number]; opening: [number, number] };
    mesh_levels: Record<string, number>; geometry: Record<string, unknown>; duty: { speed_rpm: number; poles: number; frequency_hz: number };
    gates: Record<string, number>; guide_vane_calibration: Record<string, unknown> } | null;
  reference_pack: { available: boolean; cases: number; models: number; generated_at: string | null };
}
export type Plane = { span: number; m: number[][]; rtheta: number[][]; r?: number[][]; p_pa: number[][]; c_m_s: number[][]; w_m_s: number[][];
  w_m_component: number[][]; w_theta_component: number[][] };
export interface HfFields {
  provenance: string; units: Record<string, string>; i_le: number; i_te: number; planes: Plane[];
  meridional: { r: number[][]; z: number[][]; p_pa: number[][]; cm_m_s: number[][]; cu_m_s: number[][]; c_m_s: number[][] };
  loading: { span: number; chord: number[]; suction_pa: number[]; pressure_pa: number[] }[];
  surface: { blade_points: number[][][]; blade_p_pa: number[][]; crown_rz: number[][]; band_rz: number[][]; blades: number };
}
export type Metric = { value: number; target?: number; pass?: boolean; [k: string]: unknown };
export interface HfModel {
  model_id: string; kind: string; features: string[]; deployable: boolean; metrics: Record<string, unknown>;
  targets_declared: Record<string, number>; ood: Record<string, unknown>; n_train: number; trained_at: string; provenance: Provenance;
  geometry_sha256: string; fixed_speed_rpm: number; split_sha256: string;
}
export interface Prediction {
  flow_m3_s: number; opening: number; runner_head_m: number; runner_head_sd: number; torque_n_m: number; shaft_power_w: number; shaft_power_sd: number;
  runner_efficiency: number; runner_efficiency_sd: number; cavitation_margin_pa: number; cavitation_margin_sd: number;
  out_of_distribution: boolean; in_envelope: boolean; support_distance: number; electrical_power_w?: number; feasible?: boolean;
}
export interface HillChart { model_id: string; flow_m3_s: number[]; opening: number[]; grid: Prediction[]; provenance: Provenance }
export interface Study {
  study_id: string; kind: 'optimise' | 'allocate'; model_id: string; request: Record<string, unknown>; model_note?: string | null;
  result: Record<string, unknown> & { candidate?: Prediction | null; baseline?: Prediction | null; delta?: Record<string, number> | null };
  verification?: { case_id: string; status?: string; verdict?: string; error?: Record<string, number>; solved?: Record<string, number>;
    predicted?: Record<string, number>; within_prediction_interval_90?: boolean } | null;
  decision?: string | null; decision_note?: string | null; decided_by?: string | null; decided_at?: string | null; provenance?: Provenance;
}

const live = (q: { status: string }[] | undefined) => (q ?? []).some(c => c.status === 'queued' || c.status === 'running');

export const useHfStatus = () => useQuery({ queryKey: ['hf', 'status'], queryFn: () => api<HfStatus>('/api/hydroflow/status'), refetchInterval: 30_000 });
export const useHfCases = () => useQuery({ queryKey: ['hf', 'cases'], queryFn: () => api<HfCase[]>('/api/hydroflow/cases'),
  refetchInterval: q => (live(q.state.data) ? 5_000 : false) });
export const useHfFields = (id?: string) => useQuery({ queryKey: ['hf', 'fields', id], enabled: !!id, staleTime: Infinity, retry: false,
  queryFn: () => api<HfFields>(`/api/hydroflow/cases/${id}/fields`) });
export const useHfResult = (id?: string) => useQuery({ queryKey: ['hf', 'result', id], enabled: !!id, staleTime: Infinity, retry: false,
  queryFn: () => api<HfCase & { history: { iteration: number[]; torque_n_m: number[]; runner_head_m: number[] }; residuals: Record<string, [number, number][]>;
    convergence?: { gates: Record<string, Gate>; accepted: boolean }; cavitation_screening?: { margin_pa: number; below_vapour_pressure: boolean } }>(`/api/hydroflow/cases/${id}/result`) });
export const useHfModels = () => useQuery({ queryKey: ['hf', 'models'], queryFn: () => api<HfModel[]>('/api/hydroflow/models') });
export interface FieldModel {
  model_id: string; kind: string; spans: number[]; shape: number[]; deployable: boolean; provenance: Provenance;
  target_declared: { test_nrmse_mean_max: number; must_beat: string };
  metrics: { test_nrmse_mean: number; test_nrmse_max: number; baseline_mean_field_nrmse: number; projection_floor_nrmse: number;
    n_train: number; n_test: number; modes: number; energy_captured: number };
  ood: { rule: string; max_support_distance: number }; test_case_ids: string[];
}
export interface FieldPrediction { model_id: string; provenance: string; inputs: { flow_m3_s: number; opening: number };
  planes: { span: number; m: number[][]; rtheta: number[][]; r: number[][]; p_pa: number[][] }[] }
export const useFieldModels = () => useQuery({ queryKey: ['hf', 'fieldmodels'], queryFn: () => api<FieldModel[]>('/api/hydroflow/fieldmodels') });
export const useFieldPredict = (id: string | undefined, q: number, o: number, on: boolean) => useQuery({
  queryKey: ['hf', 'fieldpredict', id, q, o], enabled: !!id && on, retry: false, staleTime: Infinity,
  queryFn: () => api<FieldPrediction>(`/api/hydroflow/fieldmodels/${id}/predict`, { method: 'POST', body: JSON.stringify({ flow_m3_s: q, opening: o }) }) });
export const useFieldTest = (id?: string) => useQuery({ queryKey: ['hf', 'fieldtest', id], enabled: !!id, staleTime: Infinity, retry: false,
  queryFn: () => api<{ model_id: string; spans: number[]; cases: Record<string, { inputs: { flow_m3_s: number; opening: number }; nrmse: number; p_pa: number[][][] }> }>(`/api/hydroflow/fieldmodels/${id}/test`) });
export const useHillChart = (id?: string) => useQuery({ queryKey: ['hf', 'hill', id], enabled: !!id, staleTime: Infinity, retry: false,
  queryFn: () => api<HillChart>(`/api/hydroflow/models/${id}/hill-chart`) });
export const useStudy = (id?: string) => useQuery({ queryKey: ['hf', 'study', id], enabled: !!id, retry: false,
  queryFn: () => api<Study>(`/api/hydroflow/studies/${id}`),
  refetchInterval: q => (q.state.data?.verification && !q.state.data.verification.verdict ? 10_000 : false) });

function useHfMutation<T, V>(fn: (v: V) => Promise<T>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries({ queryKey: ['hf'] }) });
}
const post = <T,>(path: string, body: unknown = {}) => api<T>(path, { method: 'POST', body: JSON.stringify(body) });
export const useSubmitCase = () => useHfMutation((b: { flow_m3_s: number; opening: number; mesh_level?: number; iterations?: number }) => post<HfCase>('/api/hydroflow/cases', b));
export const useCancelCase = () => useHfMutation((id: string) => post<HfCase>(`/api/hydroflow/cases/${id}/cancel`));
export const useGenerate = () => useHfMutation((b: { n: number; skip: number }) => post<HfCase[]>('/api/hydroflow/datasets/generate', b));
export const useTrainFields = () => useHfMutation(() => post<FieldModel>('/api/hydroflow/fieldmodels/train'));
export const useTrain = () => useHfMutation(() => post<HfModel>('/api/hydroflow/models/train'));
export const useOptimise = () => useHfMutation((b: { model_id: string; head_m: number; objective: string; power_target_w?: number | null }) => post<Study>('/api/hydroflow/studies/optimise', b));
export const useAllocate = () => useHfMutation((b: { model_id: string; gross_head_m: number; units_available: number; objective: string; total_flow_m3_s?: number | null; power_target_w?: number | null }) => post<Study>('/api/hydroflow/studies/allocate', b));
export const useVerify = () => useHfMutation((id: string) => post(`/api/hydroflow/studies/${id}/verify`));
export const useDecide = () => useHfMutation((b: { id: string; decision: 'accepted_for_review' | 'rejected'; note: string }) =>
  post(`/api/hydroflow/studies/${b.id}/decision`, { decision: b.decision, note: b.note }));

export const PROVENANCE: Record<Provenance, { label: string; tone: 'green' | 'violet' | 'cyan' | 'amber' | 'slate'; title: string }> = {
  cfd_solved: { label: 'CFD solved', tone: 'green', title: 'OpenFOAM simpleFoam solution that passed the recorded convergence gates' },
  reference_pack: { label: 'CFD reference pack', tone: 'cyan', title: 'Precomputed OpenFOAM results shipped with the repository (same gates)' },
  surrogate_predicted: { label: 'Surrogate predicted', tone: 'violet', title: 'Gaussian-process prediction from CFD training data, with uncertainty' },
  ai_field_estimate: { label: 'AI field estimate', tone: 'violet', title: 'POD + Gaussian-process reconstruction of a pressure plane from CFD training cases; not a CFD solution' },
  analytical: { label: 'Analytical', tone: 'amber', title: 'Closed-form engineering relation (no CFD)' },
  illustrative: { label: 'Illustrative', tone: 'slate', title: 'Display aid only; not an engineering value' },
};
