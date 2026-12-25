const fs = require("node:fs");
const path = require("node:path");
const { PDFDocument, StandardFonts, rgb } = require("pdf-lib");
const { AGREEMENT_VERSION, agreementVersion } = require("./_inspection-policy");

const template = path.join(__dirname, "../../assets/agreements/2026-12-20-service-agreement-v5.pdf");
const dateFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", year: "numeric", month: "long", day: "numeric",
  hour: "numeric", minute: "2-digit", second: "2-digit", timeZoneName: "short"
});

function signatureFor(estimate, record) {
  // A staff note about verbal or offline acceptance is not an electronic signature.
  if (record.paymentProvider === "external" && record.agreementSource !== "instant_quote") return null;
  const acceptance = estimate?.agreementAcceptance;
  const useBooking = acceptance?.signedName && !record.agreementSignedAt;
  const name = useBooking ? acceptance.signedName : record.agreementSignature;
  const timestamp = useBooking
    ? acceptance.customerAcceptedAt || acceptance.serverRecordedAt
    : record.agreementSignedAt || record.agreementAcceptedAt;
  if (typeof name !== "string" || !name.trim() || !timestamp || !Number.isFinite(Date.parse(timestamp))) return null;
  return { name: name.trim().replace(/\s+/gu, " ").normalize("NFC"), signedAt: new Date(timestamp) };
}

async function nameFont(doc, name) {
  const italic = await doc.embedFont(StandardFonts.TimesRomanItalic);
  const supported = new Set(italic.getCharacterSet());
  if (Array.from(name).every(char => supported.has(char.codePointAt(0)))) return italic;
  doc.registerFontkit(require("@pdf-lib/fontkit"));
  const file = path.join(__dirname, "../../node_modules/@fontsource/unifont/files/unifont-latin-400-normal.woff");
  const font = await doc.embedFont(fs.readFileSync(file), { subset: true });
  const glyphs = new Set(font.getCharacterSet());
  if (Array.from(name).some(char => !glyphs.has(char.codePointAt(0)))) throw new Error("Unsupported signature glyph");
  return font;
}

function fitName(name, font, width) {
  for (const size of [22, 19, 16, 14, 12, 10]) {
    const lines = [];
    let line = "";
    for (const word of name.split(" ")) {
      const next = line ? line + " " + word : word;
      if (line && font.widthOfTextAtSize(next, size) > width) {
        lines.push(line);
        line = word;
      } else line = next;
    }
    lines.push(line);
    if (lines.length * (size + 4) <= 70 && lines.every(text => font.widthOfTextAtSize(text, size) <= width)) {
      return { lines, size };
    }
  }
  // Keep even a single long, unbroken name within the signature area.
  const chars = Array.from(name);
  const lines = [];
  let line = "";
  for (const char of chars) {
    if (font.widthOfTextAtSize(line + char, 10) > width) {
      lines.push(line);
      line = "";
    }
    line += char;
  }
  if (lines.length >= 5) throw new Error("Signature exceeds the available space");
  return { lines: [...lines, line], size: 10 };
}

async function addSignature(bytes, { name, signedAt }) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const page = doc.getPages().at(-1);
  const font = await nameFont(doc, name);
  const label = await doc.embedFont(StandardFonts.HelveticaBold);
  const detail = await doc.embedFont(StandardFonts.Helvetica);
  const teal = rgb(0.02, 0.33, 0.39);
  const ink = rgb(0.04, 0.15, 0.19);
  const rule = rgb(0.71, 0.83, 0.85);
  const x = 56;
  const width = page.getWidth() - x * 2;
  const { lines, size } = fitName(name, font, width - 40);
  const top = 193 + (lines.length - 1) * (size + 4);
  page.drawRectangle({ x, y: 74, width, height: top - 74, color: rgb(0.96, 0.98, 0.98) });
  page.drawLine({ start: { x, y: top }, end: { x: x + width, y: top }, thickness: 1.5, color: teal });
  page.drawText("ELECTRONIC SIGNATURE", { x: x + 20, y: top - 25, font: label, size: 10, color: teal });
  lines.forEach((text, i) => page.drawText(text, {
    x: x + 20, y: top - 58 - i * (size + 4), size, font, color: ink
  }));
  page.drawLine({ start: { x: x + 20, y: 123 }, end: { x: x + width - 20, y: 123 }, thickness: 0.7, color: rule });
  page.drawText("Signed on " + dateFormat.format(signedAt), { x: x + 20, y: 96, font: detail, size: 11, color: ink });
  return Buffer.from(await doc.save());
}

async function serviceAgreementPdf(estimate, record) {
  const version = agreementVersion(estimate, record) || AGREEMENT_VERSION;
  if (version !== path.basename(template, ".pdf")) return null;
  let bytes;
  try {
    bytes = fs.readFileSync(template);
    const signature = signatureFor(estimate, record);
    return signature ? await addSignature(bytes, signature) : bytes;
  } catch (error) {
    // Keep the other booking documents deliverable without logging any customer data.
    console.error("Could not prepare the service agreement PDF", error.code || error.name);
    return bytes || null;
  }
}

module.exports = { serviceAgreementPdf };
