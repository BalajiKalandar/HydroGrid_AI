import { z } from "zod";
export const provenance = z.enum(["synthetic","real","hybrid"]);
export const envelope = z.object({scenarioId:z.string(),assetId:z.string(),timestamp:z.string().datetime(),provenance});
export const watershedOutput = envelope.extend({storageM3:z.number().nonnegative(),inflowM3s:z.number().nonnegative(),surfaceAreaM2:z.number().nonnegative(),waterLevelM:z.number(),permissibleReleaseM3s:z.number().nonnegative()});
export type WatershedOutput = z.infer<typeof watershedOutput>;
