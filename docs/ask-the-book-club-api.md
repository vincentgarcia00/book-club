# Chat API

Send `POST /chat` to the configured stage URL, with JSON content type and `Authorization: Bearer <Cognito access token>`. The API Gateway authorizer validates the configured pool/client and `bookclub/chat` scope; the Lambda requires an access token, not an ID token. Anonymous requests do not reach model logic. The local demo substitutes the synthetic `fixture-member` token and listens on loopback only.

```json
{
  "requestId": "c5d23457-c941-4807-a722-2ce07830f8ad",
  "message": "What is the club average for The Glass Orchard?",
  "bookId": "the_glass_orchard",
  "history": [],
  "allowSpoilers": false
}
```

The body limit is 16 KiB; messages are 1–2,000 characters. The browser sends no prior transcript. For follow-ups it can supply an identifier verified by the catalog. A generic summary is spoiler-free; request an explicit full recap to allow an ending for that turn only.

A **synthetic** example response:

```json
{
  "requestId": "c5d23457-c941-4807-a722-2ce07830f8ad",
  "answer": "The Glass Orchard (2025): Recalculated club average: 4.0 (1 rating; zero and blank entries excluded).",
  "sources": [{
    "id": "synthetic_record_1",
    "bookId": "the_glass_orchard",
    "title": "The Glass Orchard",
    "clubYear": 2025,
    "href": "#/book/the_glass_orchard",
    "tab": "⭐️ Ratings"
  }],
  "catalogUpdatedAt": "2026-12-01T00:00:00.000Z",
  "allowSpoilers": false,
  "stale": false
}
```

The catalog timestamp is the timestamp actually used. A successful warm-cache fallback may be stale. An authoritative book link is emitted only for an unambiguous site ID. It identifies the title, not model-supplied plot claims.

| HTTP status | What to do |
|---|---|
| 200 | Render answer as text. Validate book IDs before making links. |
| 202 | Request is still processing. Check again later with the same ID and body. |
| 400 | Correct invalid input before retrying. |
| 401 / 403 | Sign in again or use the invited account and correct access token. |
| 409 | ID already used, or answer is no longer cached by the browser. Resend as a new message only if the member chooses to use another request. |
| 429 | Back off. The member quota resets at midnight UTC. |
| 503 / 504 | Catalog or model is unavailable, or timed out. If the transport failed and the result is unknown, retry the same ID/body before considering a new message. |

Each accepted request uses one allowance across all internal rounds. The API never persists chat text. Same-ID retries do not start another model call, even across a UTC date boundary. A completed duplicate does not return a stored transcript or answer. Use new IDs for new messages, and do not retry IDs after 48 hours.
