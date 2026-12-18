import { z } from "zod";
export const slug = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
export const rowId = z.string().regex(/^[1-9]\d{0,19}$/);
export const form = {
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  website: z.literal("").optional(),
};
export function append(list, item) {
  return [...new Set([...(list || "").split(";").filter(Boolean), item])].join(
    ";",
  );
}
