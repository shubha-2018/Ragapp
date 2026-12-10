import type { NextApiRequest, NextApiResponse } from "next";
import { createApp, ensureReady } from "@askdocs/api/app";

/**
 * The whole Express API runs inside this Next.js process, so one deployment
 * (Vercel, Render, a container, `npm start`) serves both the UI and the API.
 *
 * `bodyParser: false` is required: multer needs the raw request stream for
 * multipart uploads. `externalResolver` tells Next that Express owns the
 * response, including the SSE stream from /api/chat.
 */
export const config = {
  api: {
    bodyParser: false,
    externalResolver: true,
  },
};

let app: ReturnType<typeof createApp> | undefined;
type ExpressArgs = Parameters<ReturnType<typeof createApp>>;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  try {
    await ensureReady();
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "The database is unavailable.";
    res.statusCode = 500;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.end(
      JSON.stringify({
        error: {
          code: "database_unavailable",
          message: `The application could not reach its database. ${message}`,
        },
      }),
    );
    return;
  }

  if (!app) app = createApp();
  app(req as unknown as ExpressArgs[0], res as unknown as ExpressArgs[1]);
}
