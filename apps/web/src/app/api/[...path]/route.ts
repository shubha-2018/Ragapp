const message =
  "Backend API is not configured. Deploy the Express API on persistent infrastructure, set Vercel production API_URL to its public URL, then redeploy. A Vercel-only deployment cannot persist SQLite, uploads, or shared retrieval.";

function apiNotConfigured(): Response {
  return Response.json(
    {
      error: {
        code: "api_not_configured",
        message,
      },
    },
    {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    },
  );
}

export const dynamic = "force-dynamic";

export function GET(): Response {
  return apiNotConfigured();
}

export function POST(): Response {
  return apiNotConfigured();
}

export function PUT(): Response {
  return apiNotConfigured();
}

export function PATCH(): Response {
  return apiNotConfigured();
}

export function DELETE(): Response {
  return apiNotConfigured();
}

export function OPTIONS(): Response {
  return apiNotConfigured();
}
