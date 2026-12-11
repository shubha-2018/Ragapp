// pdf.js ships its Node build as .mjs without a matching declaration path.
// We only use a tiny, stable slice of the API, so declare that slice loosely.
declare module "pdfjs-dist/legacy/build/pdf.mjs" {
  export interface TextItem {
    str: string;
    dir: string;
    width: number;
    height: number;
    transform: number[];
    fontName: string;
    hasEOL: boolean;
  }
  export interface TextContent {
    items: Array<TextItem | { type: string }>;
  }
  export interface PdfPage {
    getTextContent(options?: Record<string, unknown>): Promise<TextContent>;
    getViewport(options: { scale: number }): { width: number; height: number };
    cleanup(): void;
  }
  export interface PdfDocument {
    numPages: number;
    getPage(pageNumber: number): Promise<PdfPage>;
    destroy(): Promise<void>;
  }
  export function getDocument(options: {
    data: Uint8Array;
    useSystemFonts?: boolean;
    isEvalSupported?: boolean;
    disableFontFace?: boolean;
    useWorkerFetch?: boolean;
    standardFontDataUrl?: string;
    verbosity?: number;
  }): { promise: Promise<PdfDocument> };
  export const VerbosityLevel: { ERRORS: number; WARNINGS: number };
}

// pdf.js's fake worker is imported dynamically by pdf.mjs at runtime.
declare module "pdfjs-dist/legacy/build/pdf.worker.mjs";
