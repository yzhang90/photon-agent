import { z } from "zod";

export const Intent = z
  .object({
    action: z.enum(["search", "order", "unclear"]),
    product: z.string().nullable(),
    quantity: z.number().int().positive().default(1),
    constraints: z.string().default(""),
  })
  .refine(
    (i) => i.action === "unclear" || (i.product !== null && i.product.length > 0),
    { message: "product must be a non-empty string when action is search or order" },
  );

export type Intent = z.infer<typeof Intent>;

export type ChatMessage = {
  role: "user" | "assistant";
  content: string;
};
