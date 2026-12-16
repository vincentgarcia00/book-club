export interface ChatRequest {
  requestId: string;
  message: string;
  bookId?: string;
  history: [];
  allowSpoilers: boolean;
}

export interface ChatSource {
  id: string;
  bookId: string;
  title: string;
  clubYear?: number;
  href?: string;
  tab?: string;
}

export interface ChatReply {
  answer: string;
  sources: ChatSource[];
  catalogUpdatedAt?: string;
  requestId: string;
  stale?: boolean;
  allowSpoilers?: boolean;
}

export class ChatRequestError extends Error {
  constructor(
    public status: number,
    public retry: "same" | "new" | "none",
    message: string
  ) { super(message); }
}

export const validBookId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 512 &&
  !Array.from(value).some(char => char.charCodeAt(0) <= 31 || char.charCodeAt(0) === 127);

export function knownSourceLink(source: ChatSource, ids: ReadonlySet<string>): string | undefined {
  if (!validBookId(source.bookId) || !ids.has(source.bookId)) return undefined;
  try {
    const link = "#/book/" + encodeURIComponent(source.bookId);
    return source.href === link ? link : undefined;
  } catch {
    return undefined;
  }
}

export function makeRequest(message: string, allowSpoilers: boolean, bookId?: string): ChatRequest {
  // Stateless by design: do not send prior transcript or material derived from spoiler-bearing turns.
  return { requestId: window.crypto.randomUUID(), message: message.trim(),
    ...(validBookId(bookId) ? { bookId } : {}), history: [], allowSpoilers };
}

export function referencesPriorBook(message: string): boolean {
  return /\b(?:this book|that book|this one|that one|the ending|its (?:plot|ending|author|rating))\b|^(?:more(?: detail)?|tell me more|who (?:picked|rated) it|what about (?:it|the author)|give me (?:some )?more details)[?.! ]*$/i.test(message);
}

type Payload = Record<string, unknown>;
const isObject = (value: unknown): value is Payload => Boolean(value) && typeof value === "object" && !Array.isArray(value);

export async function postChat(apiUrl: string, token: string, body: ChatRequest, signal: AbortSignal): Promise<ChatReply> {
  let result: Response;
  try {
    result = await fetch(apiUrl + "/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify(body),
      signal,
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
    });
  } catch {
    throw new ChatRequestError(0, "same", signal.aborted
      ? "The request took too long. You can check the same message again without spending another request."
      : "Couldn’t reach chat. Check your connection and retry the same message.");
  }

  let data: Payload | undefined;
  try {
    const value: unknown = await result.json();
    if (isObject(value)) data = value;
  } catch {
    if (signal.aborted) throw new ChatRequestError(0, "same",
      "The response took too long. Retry the same message to preserve your allowance.");
    // API Gateway can return an empty or non-JSON error body.
  }
  const { status } = result;
  if (status === 202) throw new ChatRequestError(status, "same", "The club is still working on this message. Wait a few seconds, then check again.");
  if (status === 400) throw new ChatRequestError(status, "none", "The message wasn’t accepted. Edit it and send it again.");
  if (status === 401) throw new ChatRequestError(status, "none", "Your session expired. Sign in again to continue.");
  if (status === 403) throw new ChatRequestError(status, "none", "This session doesn’t have chat access. Sign in with your invited account.");
  if (status === 409) throw new ChatRequestError(status, "new", data?.code === "already_processed"
    ? "This message was already processed, but its answer is no longer in this tab. Sending it as a new message uses another request."
    : "This message couldn’t be retried under its original ID. Send it as a new message if needed.");
  if (status === 429) throw new ChatRequestError(status, "same", ["daily_limit", "daily_quota", "quota_exceeded", "quota"].includes(String(data?.code))
    ? "You’ve reached today’s chat limit. Try after midnight UTC."
    : "Chat is busy or you’ve reached your limit. Wait before trying again.");
  if (status === 504) throw new ChatRequestError(status, data?.requestId === body.requestId ? "new" : "same",
    "Chat timed out before it could give a reply. Try again when you’re ready.");
  if (!result.ok) throw new ChatRequestError(status, data?.requestId === body.requestId ? "new" : "same",
    "The catalog or chat service is temporarily unavailable. Try again shortly.");
  if (!data || typeof data.answer !== "string" || !data.answer.trim() || data.requestId !== body.requestId) {
    throw new ChatRequestError(status, "same", "Chat didn’t return a usable answer. Retry the same message to check its status.");
  }

  const sources: ChatSource[] = [];
  for (const source of Array.isArray(data.sources) ? data.sources.slice(0, 20) : []) {
    if (!isObject(source) || !validBookId(source.id) || !validBookId(source.bookId) || typeof source.title !== "string") continue;
    sources.push({
      id: source.id, bookId: source.bookId, title: source.title.slice(0, 250),
      clubYear: typeof source.clubYear === "number" ? source.clubYear : undefined,
      href: typeof source.href === "string" ? source.href : undefined,
      tab: typeof source.tab === "string" ? source.tab.slice(0, 80) : undefined,
    });
  }
  return {
    answer: data.answer.slice(0, 12000), sources, requestId: body.requestId,
    catalogUpdatedAt: typeof data.catalogUpdatedAt === "string" ? data.catalogUpdatedAt : undefined,
    stale: data.stale === true,
    allowSpoilers: typeof data.allowSpoilers === "boolean" ? data.allowSpoilers : undefined,
  };
}
