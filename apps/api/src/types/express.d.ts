import type { UserRow } from "../db/index.js";

declare global {
  namespace Express {
    interface Request {
      user?: UserRow;
      sessionId?: string;
    }
  }
}

export {};
