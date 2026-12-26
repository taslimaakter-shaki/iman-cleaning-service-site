// The cleaner document uses explicit fields. Some older bookings also put
// charges in a free-text label or alongside the customer's instructions.
function visitText(value) {
  if (typeof value !== "string") return value;
  return value
    .replace(/\b(?:price|cost|subtotal|total|balance|paid|fee|tax|discount|deposit|refund|rate|charge)\s*(?:of|is|was|:|=)?\s*(?:USD\s*|\$\s*)?\d[\d,.]*%?/gi, "[hidden]")
    .replace(/(?:[$€£]\s*|\bUSD\s*)\d[\d,]*(?:\.\d+)?|\b\d[\d,]*(?:\.\d+)?\s*(?:dollars?|USD)\b/gi, "[hidden]")
    .replace(/\b\d+(?:\.\d+)?\s*%\s*(?:off|fee|discount|deposit|tax|surcharge|gratuity|tip)\b/gi, "[hidden]");
}

// Contact details can also be typed into an access note or address.
// Preserve apartment numbers, dates, times, gate codes and ZIP codes.
function withoutContact(value) {
  if (typeof value !== "string") return value;
  return value
    .replace(/[^\s<>()@,;:]+@[^\s<>()@,;:]+\.[a-z]{2,}/gi,"[hidden]")
    .replace(/(?<!\d)(?:\+?1[ .\t-]*)?\(?\d{3}\)?[ .\t-]*\d{3}[ .\t-]*\d{4}(?!\d)(?:\s*(?:ext\.?|x)\s*\d+)?/gi,"[hidden]")
    .replace(/\+\d(?:[ \t().-]*\d){7,14}(?!\d)/g,"[hidden]")
    .replace(/\b(?:call|tel|phone|text|mobile)\s*:?\s*\d{3}[ .-]?\d{4}\b/gi,"[hidden]");
}

module.exports = { visitText, withoutContact };
