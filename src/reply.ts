import type { Intent } from "./intent";

export function formatReply(intent: Intent): string {
  switch (intent.action) {
    case "search": {
      const qty = intent.quantity > 1 ? ` (×${intent.quantity})` : "";
      const extra = intent.constraints ? `, ${intent.constraints}` : "";
      return `Got it — searching for ${intent.product}${qty}${extra}.`;
    }
    case "order": {
      const qty = intent.quantity > 1 ? `${intent.quantity}× ` : "";
      const extra = intent.constraints ? ` (${intent.constraints})` : "";
      return `On it — placing an order for ${qty}${intent.product}${extra}.`;
    }
    case "unclear":
      return `I'm your shopping assistant — what are you looking to buy? (e.g. "find AirPods under $200" or "order a new toothbrush")`;
  }
}
