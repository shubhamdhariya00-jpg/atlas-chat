import { findPackageJSON } from "node:module";
import { dirname, join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { HttpError } from "./http";

export type Section = { location: string | null; body: string };
const types = new Set(["pdf", "docx", "txt", "md", "markdown"]);
const MAX_CHARS = 2_500_000;

export function fileType(name: string) {
  const type = name.split(".").at(-1)?.toLowerCase() ?? "";
  if (!types.has(type)) throw new HttpError(415, "Choose a PDF, DOCX, TXT, or Markdown file.");
  return type;
}

export function validateBytes(type: string, bytes: Buffer) {
  if (!bytes.length) throw new HttpError(400, "The file is empty.");
  if (type === "pdf" && !bytes.subarray(0, 1024).includes(Buffer.from("%PDF-"))) {
    throw new HttpError(415, "The file is not a valid PDF.");
  }
  if (type === "docx" && bytes.subarray(0, 4).toString("hex") !== "504b0304") {
    throw new HttpError(415, "The file is not a valid DOCX.");
  }
  if (!["pdf", "docx"].includes(type)) {
    try {
      if (new TextDecoder("utf-8", { fatal: true }).decode(bytes).includes("\0")) throw new Error();
    } catch {
      throw new HttpError(415, "Text files must contain UTF-8 text.");
    }
  }
}

export async function extract(name: string, bytes: Buffer): Promise<Section[]> {
  const type = fileType(name);
  if (type === "pdf") {
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const manifest = findPackageJSON("pdfjs-dist", pathToFileURL(join(process.cwd(), "package.json")));
    if (!manifest) throw new Error("PDF text extraction assets are unavailable.");
    const assets = dirname(manifest);
    const task = getDocument({
      data: new Uint8Array(bytes),
      disableFontFace: true,
      standardFontDataUrl: join(assets, "standard_fonts") + sep,
      cMapUrl: join(assets, "cmaps") + sep,
      cMapPacked: true,
    });
    try {
      const pdf = await task.promise;
      if (pdf.numPages > 1500) throw new Error("PDFs may contain up to 1,500 pages.");
      const sections: Section[] = [];
      let total = 0;
      for (let i = 1; i <= pdf.numPages; i += 1) {
        const page = await pdf.getPage(i);
        const { items } = await page.getTextContent();
        const body = items.map(item => "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "").join("");
        page.cleanup();
        total += body.length;
        if (total > MAX_CHARS) throw new Error("The extracted text exceeds the document limit.");
        sections.push({ location: `Page ${i}`, body });
      }
      return sections;
    } finally {
      await task.destroy();
    }
  }
  if (type === "docx") {
    // Reject ZIP64 and archives whose central directory declares excessive inflation before handing off to the parser.
    let end = -1;
    for (let offset = bytes.length - 22; offset >= Math.max(0, bytes.length - 65557); offset--) {
      if (bytes.readUInt32LE(offset) === 0x06054b50 && offset + 22 + bytes.readUInt16LE(offset + 20) === bytes.length) { end = offset; break; }
    }
    if (end < 0) throw new Error("The DOCX archive is invalid.");
    let pos = bytes.readUInt32LE(end + 16);
    let inflated = 0;
    const entries = bytes.readUInt16LE(end + 10);
    if (entries > 3000) throw new Error("The DOCX contains too many entries.");
    for (let i = 0; i < entries; i += 1) {
      if (pos + 46 > end || bytes.readUInt32LE(pos) !== 0x02014b50) throw new Error("The DOCX archive is invalid.");
      inflated += bytes.readUInt32LE(pos + 24);
      if (inflated > 50_000_000) throw new Error("The DOCX uncompressed size exceeds the limit.");
      pos += 46 + bytes.readUInt16LE(pos + 28) + bytes.readUInt16LE(pos + 30) + bytes.readUInt16LE(pos + 32);
    }
    const mammoth = await import("mammoth");
    const { value } = await mammoth.extractRawText({ buffer: bytes });
    if (value.length > MAX_CHARS) throw new Error("The extracted text exceeds the document limit.");
    return [{ location: null, body: value }];
  }
  const text = bytes.toString("utf8");
  if (text.length > MAX_CHARS) throw new Error("The extracted text exceeds the document limit.");
  if (type === "txt") return [{ location: null, body: text }];
  const sections: Section[] = [{ location: null, body: "" }];
  for (const line of text.split(/\r?\n/)) {
    const heading = line.match(/^#{1,6}\s+(.+)$/)?.[1];
    if (heading) sections.push({ location: heading.trim().slice(0, 140), body: "" });
    else sections[sections.length - 1].body += line + "\n";
  }
  return sections;
}

export function chunkSections(sections: Section[]) {
  const chunks: Section[] = [];
  for (const { location, body } of sections) {
    const text = body.replace(/\0/g, "").replace(/[ \t]+/g, " ").trim();
    for (let start = 0; start < text.length;) {
      let end = Math.min(start + 1700, text.length);
      if (end < text.length) {
        const boundary = Math.max(text.lastIndexOf("\n", end), text.lastIndexOf(" ", end));
        if (boundary > start + 1100) end = boundary;
        if (/[\uD800-\uDBFF]/.test(text[end - 1])) end -= 1;
      }
      chunks.push({ location, body: text.slice(start, end).trim() });
      if (end === text.length) break;
      start = end - 150;
      if (/[\uDC00-\uDFFF]/.test(text[start])) start += 1;
    }
  }
  return chunks.filter(chunk => chunk.body);
}
