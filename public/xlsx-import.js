const MAX_WORKBOOK_SIZE = 8 * 1024 * 1024;
const MAX_XML_ENTRY_SIZE = 24 * 1024 * 1024;

function attributeValue(attributes, name) {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\s)${escapedName}\\s*=\\s*(['"])(.*?)\\1`).exec(attributes);
  return match ? match[2] : "";
}

function decodeXmlText(value) {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function textNodes(xml) {
  return [...xml.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)]
    .map((match) => decodeXmlText(match[1]))
    .join("");
}

function columnIndex(reference) {
  const letters = /^([A-Z]+)/i.exec(reference);
  if (!letters) return -1;
  return [...letters[1].toUpperCase()].reduce(
    (index, letter) => index * 26 + letter.charCodeAt(0) - 64,
    0,
  ) - 1;
}

async function workbookEntries(buffer) {
  const bytes = buffer instanceof ArrayBuffer
    ? new Uint8Array(buffer)
    : ArrayBuffer.isView(buffer)
      ? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
      : null;
  if (!bytes) throw new Error("Could not read the Excel workbook data.");
  if (bytes.length > MAX_WORKBOOK_SIZE) {
    throw new Error("Choose an Excel workbook no larger than 8 MB.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const searchStart = Math.max(0, bytes.length - 65_557);
  let endOffset = -1;
  for (let offset = bytes.length - 22; offset >= searchStart; offset--) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      endOffset = offset;
      break;
    }
  }
  if (endOffset < 0) throw new Error("This is not a valid .xlsx workbook.");

  const entryCount = view.getUint16(endOffset + 10, true);
  let directoryOffset = view.getUint32(endOffset + 16, true);
  if (entryCount > 1000 || directoryOffset === 0xffffffff) {
    throw new Error("This Excel workbook uses an unsupported ZIP format.");
  }
  const entries = new Map();
  for (let index = 0; index < entryCount; index++) {
    if (view.getUint32(directoryOffset, true) !== 0x02014b50) {
      throw new Error("The Excel workbook ZIP directory is invalid.");
    }
    const method = view.getUint16(directoryOffset + 10, true);
    const compressedSize = view.getUint32(directoryOffset + 20, true);
    const uncompressedSize = view.getUint32(directoryOffset + 24, true);
    const nameLength = view.getUint16(directoryOffset + 28, true);
    const extraLength = view.getUint16(directoryOffset + 30, true);
    const commentLength = view.getUint16(directoryOffset + 32, true);
    const localOffset = view.getUint32(directoryOffset + 42, true);
    const nameStart = directoryOffset + 46;
    const name = new TextDecoder().decode(bytes.subarray(nameStart, nameStart + nameLength));
    if (uncompressedSize > MAX_XML_ENTRY_SIZE || localOffset === 0xffffffff) {
      throw new Error("The Excel workbook contains an unsupported oversized ZIP entry.");
    }
    entries.set(name, { method, compressedSize, uncompressedSize, localOffset });
    directoryOffset += 46 + nameLength + extraLength + commentLength;
  }

  return async (name) => {
    const entry = entries.get(name);
    if (!entry) return null;
    const localOffset = entry.localOffset;
    if (view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new Error("The Excel workbook contains an invalid ZIP entry.");
    }
    const nameLength = view.getUint16(localOffset + 26, true);
    const extraLength = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + nameLength + extraLength;
    const compressed = bytes.subarray(dataStart, dataStart + entry.compressedSize);
    if (entry.method === 0) return new TextDecoder().decode(compressed);
    if (entry.method !== 8 || typeof DecompressionStream === "undefined") {
      throw new Error("This browser cannot decompress this Excel workbook. Use a current version of Chrome or Edge.");
    }
    const stream = new Blob([compressed]).stream()
      .pipeThrough(new DecompressionStream("deflate-raw"));
    const expanded = await new Response(stream).arrayBuffer();
    if (expanded.byteLength > MAX_XML_ENTRY_SIZE) {
      throw new Error("The Excel workbook contains an oversized XML entry.");
    }
    return new TextDecoder().decode(expanded);
  };
}

function normalizeWorkbookPath(target) {
  const parts = target.startsWith("/") ? [] : ["xl"];
  for (const part of target.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

function cellValue(attributes, body, sharedStrings) {
  const type = attributeValue(attributes, "t");
  if (type === "inlineStr") return textNodes(body || "");
  const value = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body || "");
  if (!value) return "";
  const text = decodeXmlText(value[1]);
  if (type === "s") return sharedStrings[Number(text)] || "";
  return text;
}

function worksheetRows(xml, sharedStrings) {
  return [...xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)].map((rowMatch) => {
    const cells = [];
    for (const cellMatch of rowMatch[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const reference = attributeValue(cellMatch[1], "r");
      const index = columnIndex(reference);
      if (index >= 0) cells[index] = cellValue(cellMatch[1], cellMatch[2] || "", sharedStrings);
    }
    return cells;
  });
}

export async function parseTrackingWorkbook(buffer) {
  const readEntry = await workbookEntries(buffer);
  const workbook = await readEntry("xl/workbook.xml");
  const relationships = await readEntry("xl/_rels/workbook.xml.rels");
  if (!workbook || !relationships) {
    throw new Error("The workbook is missing its worksheet information.");
  }
  const sheet = /<sheet\b([^>]*)\/?>/.exec(workbook);
  if (!sheet) throw new Error("The workbook has no worksheets.");
  const relationshipId = attributeValue(sheet[1], "r:id");
  const relationship = [...relationships.matchAll(/<Relationship\b([^>]*)\/?>/g)]
    .map((match) => match[1])
    .find((attributes) => attributeValue(attributes, "Id") === relationshipId);
  const target = relationship && attributeValue(relationship, "Target");
  if (!target) throw new Error("The workbook's first worksheet could not be found.");

  const sheetXml = await readEntry(normalizeWorkbookPath(target));
  if (!sheetXml) throw new Error("The workbook's first worksheet is missing.");
  const sharedXml = await readEntry("xl/sharedStrings.xml");
  const sharedStrings = sharedXml
    ? [...sharedXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((match) => textNodes(match[1]))
    : [];
  const sheetRows = worksheetRows(sheetXml, sharedStrings);
  const headerRow = sheetRows.find((row) => row.some((value) => String(value || "").trim()));
  if (!headerRow) throw new Error("The worksheet is empty.");
  const headers = headerRow.map((value) => String(value || "").trim().toLowerCase().replace(/[^a-z0-9]/g, ""));
  const bookingColumn = headers.findIndex((header) =>
    header === "awb" || header === "booking" || header === "bookingnumber" ||
    header === "awbnumber" || header === "awbbooking" || header === "awbbookingnumber",
  );
  const trackingColumn = headers.findIndex((header) =>
    header === "deliverytrackingno" || header === "deliverytrackingnumber" ||
    header === "trackingno" || header === "trackingnumber",
  );
  if (bookingColumn < 0) throw new Error("Add an AWB or Booking number column to the worksheet.");
  if (trackingColumn < 0) throw new Error("Add a Delivery Tracking no column to the worksheet.");

  const headerIndex = sheetRows.indexOf(headerRow);
  return sheetRows.slice(headerIndex + 1).map((row) => ({
    booking: String(row[bookingColumn] || "").trim(),
    tracking: String(row[trackingColumn] || "").trim(),
  }));
}
