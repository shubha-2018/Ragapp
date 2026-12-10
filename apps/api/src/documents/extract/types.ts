export interface ExtractedLine {
  /** 1-based page number. */
  page: number;
  /** Raw text with table cells joined by " | ". */
  text: string;
  /** Present when the line looks like a table row. */
  cells?: string[];
  isTable: boolean;
  /** Vertical position from the bottom of the page (PDF coordinates). */
  y?: number;
}

export interface ExtractedPage {
  page: number;
  width: number;
  lines: ExtractedLine[];
}

export interface ExtractedDocument {
  pages: ExtractedPage[];
  pageCount: number;
  /** Plain text, useful for debugging and for the "no tables" path. */
  text: string;
}
