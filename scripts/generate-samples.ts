import { PDFDocument, rgb } from "pdf-lib";
import { fileURLToPath } from "node:url";
import fs from "node:fs";

const SAMPLES_DIR = fileURLToPath(new URL("../samples/", import.meta.url));
const PAGE_HEIGHT = 842;

function newPage(doc: PDFDocument, width = 595, height = 842) {
  return doc.addPage([width, height]);
}

function addLine(
  page: ReturnType<PDFDocument["addPage"]>,
  text: string,
  y: number,
  size = 11,
) {
  page.drawText(text, { x: 72, y, size, color: rgb(0, 0, 0) });
}

function addTable(
  page: ReturnType<PDFDocument["addPage"]>,
  rows: string[][],
  startY: number,
) {
  const colWidth = 160;
  let y = startY;
  for (const row of rows) {
    row.forEach((cell, index) => {
      page.drawText(cell, {
        x: 72 + index * colWidth,
        y,
        size: 10,
        color: rgb(0, 0, 0),
      });
    });
    y -= 16;
  }
}

async function buildAgreement(
  filename: string,
  extraClause: string | null,
): Promise<void> {
  const doc = await PDFDocument.create();
  const page = newPage(doc);

  addLine(page, "Acme Service Agreement", PAGE_HEIGHT - 72, 16);
  addLine(page, "Agreement between Acme Corp and Beta LLC.", PAGE_HEIGHT - 100);
  addLine(
    page,
    "Clause 1: The services are provided by Acme Corp.",
    PAGE_HEIGHT - 130,
  );
  addLine(
    page,
    "Clause 2: Either party may terminate with 30 days written notice.",
    PAGE_HEIGHT - 160,
  );
  addLine(
    page,
    "Clause 3: Payment is due within 14 days of invoice.",
    PAGE_HEIGHT - 190,
  );
  if (extraClause) {
    addLine(page, extraClause, PAGE_HEIGHT - 220);
  }

  addTable(page, [["Item", "Description", "Price"]], PAGE_HEIGHT - 260);
  await fs.writeFileSync(filename, await doc.save());
}

async function buildHandbook(filename: string): Promise<void> {
  const doc = await PDFDocument.create();
  const page = newPage(doc);

  addLine(page, "Employee Handbook 2026", PAGE_HEIGHT - 72, 16);
  addLine(
    page,
    "The following table lists benefits by eligibility.",
    PAGE_HEIGHT - 100,
  );
  addTable(
    page,
    [
      ["Benefit", "Eligibility", "Amount"],
      ["Health insurance", "Full-time employees", "Monthly"],
      ["Leave allowance", "All employees", "20 days/year"],
    ],
    PAGE_HEIGHT - 140,
  );

  await fs.writeFileSync(filename, await doc.save());
}

async function main(): Promise<void> {
  fs.mkdirSync(SAMPLES_DIR, { recursive: true });
  await buildAgreement(`${SAMPLES_DIR}acme-service-agreement.pdf`, null);
  await buildAgreement(
    `${SAMPLES_DIR}acme-service-agreement v2.pdf`,
    "Clause 4: The termination notice period is 60 days.",
  );
  await buildHandbook(`${SAMPLES_DIR}employee-handbook-2026.pdf`);
  console.log("Sample PDFs written to", SAMPLES_DIR);
}

void main();
