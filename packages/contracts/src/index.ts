import { z } from "zod";
export * as v1 from "./v1.js";
export { caseConfig } from "./config.js";
// Existing exports remain legacy v0 compatibility only. New records use v1.
export const provenance = z.enum(["synthetic","real","hybrid"]);
export const envelope = z.object({scenarioId:z.string(),assetId:z.string(),timestamp:z.string().datetime(),provenance});
export const watershedOutput = envelope.extend({storageM3:z.number().nonnegative(),inflowM3s:z.number().nonnegative(),surfaceAreaM2:z.number().nonnegative(),waterLevelM:z.number(),permissibleReleaseM3s:z.number().nonnegative()});
export type WatershedOutput = z.infer<typeof watershedOutput>;

export const dispatchMode = z.enum(["water_priority","grid_priority","hybrid","manual"]);
export const dispatchRequest = envelope.extend({
 mode:dispatchMode, stepSeconds:z.number().positive(), solarMW:z.number().nonnegative(),
 hydroMW:z.number().nonnegative(), gridDemandMW:z.number().nonnegative(),
 manualPumpFraction:z.number().min(0).max(1).optional()
}).refine(v=>v.mode!=="manual" || v.manualPumpFraction!==undefined,{message:"Manual mode requires pump fraction"});
export const dispatchOutput = envelope.extend({
 mode:dispatchMode, pumpMW:z.number().nonnegative(), gridMW:z.number().nonnegative(),
 curtailedMW:z.number().nonnegative(), gridShortfallMW:z.number().nonnegative(),
 returnedWaterM3:z.number().nonnegative(), upperStorageM3:z.number().nonnegative(),
 lowerStorageM3:z.number().nonnegative(), reasons:z.array(z.string())
});
