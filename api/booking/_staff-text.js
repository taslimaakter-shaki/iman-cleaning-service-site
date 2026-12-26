// The cleaner document uses explicit fields. Some older bookings also put
// charges in a free-text label or alongside the customer's instructions.
function visitText(value) {
  if (typeof value !== "string") return value;
  return value
    .replace(/\b(?:price|cost|subtotal|total|balance|paid|fee|tax|discount|deposit|refund|rate|charge)\s*(?:of|is|was|:|=)?\s*(?:USD\s*|\$\s*)?\d[\d,.]*%?/gi, "[hidden]")
    .replace(/(?:[$€£]\s*|\bUSD\s*)\d[\d,]*(?:\.\d+)?|\b\d[\d,]*(?:\.\d+)?\s*(?:dollars?|USD)\b/gi, "[hidden]")
    .replace(/\b\d+(?:\.\d+)?\s*%\s*(?:off|fee|discount|deposit|tax|surcharge|gratuity|tip)\b/gi, "[hidden]");
}

module.exports = { visitText };
