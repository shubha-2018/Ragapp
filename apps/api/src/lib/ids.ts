import { createHash, randomBytes, randomUUID } from "node:crypto";

export const newId = (): string => randomUUID();

export const newToken = (): string => randomBytes(32).toString("base64url");

export const sha256 = (value: string | Buffer): string =>
  createHash("sha256").update(value).digest("hex");
