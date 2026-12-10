export interface SseEvent {
  event: string;
  data: Record<string, unknown>;
}

/**
 * Consume a text/event-stream body. Calls onEvent for every event and resolves
 * when the stream closes.
 */
export async function consumeSse(
  response: Response,
  onEvent: (event: string, data: Record<string, unknown>) => void,
): Promise<void> {
  if (!response.body) return;

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let eventName = "";
  let dataLines: string[] = [];

  const dispatch = () => {
    if (dataLines.length === 0) return;
    const payload = dataLines.join("\n");
    try {
      onEvent(eventName || "message", JSON.parse(payload) as Record<string, unknown>);
    } catch {
      // Ignore malformed keep-alive payloads.
    }
    dataLines = [];
    eventName = "";
  };

  const readChunk = async (chunk: string) => {
    buffer += chunk;
    let newlineIndex = buffer.indexOf("\n");
    while (newlineIndex !== -1) {
      const line = buffer.slice(0, newlineIndex).replace(/\r$/, "");
      buffer = buffer.slice(newlineIndex + 1);

      if (line === "") {
        dispatch();
      } else if (line.startsWith("event:")) {
        eventName = line.slice("event:".length).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice("data:".length).trim());
      }
      newlineIndex = buffer.indexOf("\n");
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        const text = decoder.decode(value, { stream: true });
        await readChunk(text);
      }
    }
    await readChunk("");
    dispatch();
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
