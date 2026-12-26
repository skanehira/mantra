import { z } from "zod";

export const autoUpdateIntervalMin = 1;
export const autoUpdateIntervalMax = 1440;
export const defaultAutoUpdateIntervalMinutes = 30;
export const autoUpdateIntervalSettingKey = "auto_update_interval_minutes";

export const autoUpdateIntervalSchema = z
  .number()
  .int()
  .min(autoUpdateIntervalMin)
  .max(autoUpdateIntervalMax);

export const autoUpdateInputSchema = z.strictObject({
  intervalMinutes: autoUpdateIntervalSchema,
});

export const autoUpdateViewSchema = z.object({
  intervalMinutes: autoUpdateIntervalSchema,
});

export type AutoUpdateInput = z.infer<typeof autoUpdateInputSchema>;
export type AutoUpdateView = z.infer<typeof autoUpdateViewSchema>;

export const autoUpdateInvalidMessage = "確認の間隔は 1〜1440 の整数で指定してください。";

export function readAutoUpdateInterval(value: unknown): number {
  return autoUpdateIntervalSchema.safeParse(value).data ?? defaultAutoUpdateIntervalMinutes;
}
